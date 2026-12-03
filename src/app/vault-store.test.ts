import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  SETTINGS_ID,
  ValidationError,
  readSafeInt,
  readString,
  isRecord,
  InvalidEntityError,
} from '../domain';
import type { TransactionInput, ValidationCode } from '../domain';
import { DexieAdapter, EncryptedRepo, isUuid } from '../storage';
import type { EncryptedRecord, StorageAdapter, VaultMeta, WriteOp } from '../storage';
import { CorruptDataError, UnsupportedDataVersionError } from './errors';
import { DATA_VERSION, VaultStore } from './vault-store';

let key: CryptoKey;
beforeAll(async () => {
  key = await deriveKey('una frase larga para las pruebas', generateSalt(), KDF_ITERATIONS);
});

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function freshDb(): { adapter: DexieAdapter; name: string } {
  const name = `vault-store-${String(Date.now())}-${String(counter++)}`;
  const entry = { adapter: new DexieAdapter(name), name };
  opened.push(entry);
  return entry;
}
/** Otra conexión a la misma base (como una segunda pestaña o un nuevo desbloqueo). */
function reopen(name: string): DexieAdapter {
  const adapter = new DexieAdapter(name);
  opened.push({ adapter, name });
  return adapter;
}

afterEach(async () => {
  for (const { adapter, name } of opened.splice(0)) {
    adapter.close();
    await Dexie.delete(name);
  }
});

const cashId = DEFAULT_ACCOUNTS[0]?.id ?? '';
const groceriesId = DEFAULT_CATEGORIES[0]?.id ?? '';
const baseInput: TransactionInput = {
  date: '2026-11-30',
  amountMinor: 123456,
  currency: 'ARS',
  categoryId: groceriesId,
  accountId: cashId,
  note: 'Supermercado Día',
};

function counts(store: VaultStore): [number, number, number] {
  const s = store.getSnapshot();
  return [s.accounts.length, s.categories.length, s.transactions.length];
}

async function codeOf(promise: Promise<unknown>): Promise<ValidationCode | undefined> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ValidationError) return error.code;
    throw error;
  }
  return undefined;
}

/** Adapter que delega en uno real pero permite hacer fallar `transaction`. */
class FlakyAdapter implements StorageAdapter {
  failTransactions = false;
  constructor(private readonly inner: DexieAdapter) {}
  getMeta(): Promise<VaultMeta | undefined> {
    return this.inner.getMeta();
  }
  initMeta(meta: VaultMeta): Promise<void> {
    return this.inner.initMeta(meta);
  }
  countRecords(): Promise<number> {
    return this.inner.countRecords();
  }
  get(store: string, id: string): Promise<EncryptedRecord | undefined> {
    return this.inner.get(store, id);
  }
  getAll(store: string): Promise<EncryptedRecord[]> {
    return this.inner.getAll(store);
  }
  put(record: EncryptedRecord): Promise<void> {
    return this.inner.put(record);
  }
  delete(store: string, id: string): Promise<void> {
    return this.inner.delete(store, id);
  }
  transaction(ops: readonly WriteOp[]): Promise<void> {
    if (this.failTransactions) return Promise.reject(new Error('falla simulada'));
    return this.inner.transaction(ops);
  }
  close(): void {
    this.inner.close();
  }
}

describe('VaultStore: siembra y carga', () => {
  it('el primer load siembra; otro VaultStore sobre la misma base no cambia los conteos', async () => {
    const { adapter, name } = freshDb();
    const first = new VaultStore(adapter, key);
    await first.load();
    expect(counts(first)).toStrictEqual([3, 15, 0]);
    expect(await adapter.countRecords()).toBe(19);

    const second = new VaultStore(reopen(name), key);
    await second.load();
    expect(counts(second)).toStrictEqual([3, 15, 0]);
    expect(await adapter.countRecords()).toBe(19);
    expect(second.getSnapshot().categories.every((c) => isUuid(c.id))).toBe(true);
  });

  it('dos load en paralelo sobre una base vacía no duplican', async () => {
    const { adapter, name } = freshDb();
    const a = new VaultStore(adapter, key);
    const b = new VaultStore(reopen(name), key);
    await Promise.all([a.load(), b.load()]);
    expect(counts(a)).toStrictEqual([3, 15, 0]);
    expect(counts(b)).toStrictEqual([3, 15, 0]);
    expect(await adapter.countRecords()).toBe(19);
  });

  it('un registro adulterado (1 byte) -> CorruptDataError y no se borra nada', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    await store.createTransaction(baseInput);
    const before = await adapter.countRecords();

    const [record] = await adapter.getAll('transactions');
    if (record === undefined) throw new Error('falta el movimiento');
    const tampered = new Uint8Array(record.ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await adapter.put({ ...record, ciphertext: tampered });

    const reloaded = new VaultStore(reopen(name), key);
    const error = await reloaded.load().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CorruptDataError);
    if (error instanceof CorruptDataError) {
      expect(error.collection).toBe('transactions');
      expect(error.message).not.toContain('Supermercado');
    }
    expect(await adapter.countRecords()).toBe(before);
  });

  it('filas con forma rota (iv vacío, ciphertext no binario) -> CorruptDataError', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    await store.createTransaction(baseInput);
    const [record] = await adapter.getAll('transactions');
    if (record === undefined) throw new Error('falta el movimiento');

    await adapter.put({ ...record, iv: new Uint8Array(0) });
    await expect(new VaultStore(reopen(name), key).load()).rejects.toBeInstanceOf(CorruptDataError);

    // Cast doble inevitable: fuerza un valor que el tipo prohíbe (dato adulterado en disco).
    const notBinary = 'basura' as unknown as EncryptedRecord['ciphertext'];
    await adapter.put({ ...record, ciphertext: notBinary });
    await expect(new VaultStore(reopen(name), key).load()).rejects.toBeInstanceOf(CorruptDataError);
    expect(await adapter.countRecords()).toBe(20);
  });

  it('un registro que descifra pero no valida -> CorruptDataError', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    const bad = new EncryptedRepo(adapter, key, 'accounts', (v: unknown) => {
      if (!isRecord(v)) throw new InvalidEntityError('x', 'y');
      return { id: readString(v, 'x', 'id') };
    });
    await bad.put({ id: '99999999-9999-4999-8999-999999999999' });
    const error = await new VaultStore(reopen(name), key).load().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CorruptDataError);
  });

  it('settings.dataVersion mayor al soportado -> UnsupportedDataVersionError', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    const settings = new EncryptedRepo(adapter, key, 'settings', (v: unknown) => {
      if (!isRecord(v)) throw new InvalidEntityError('settings', 'root');
      return { id: readString(v, 'settings', 'id'), dataVersion: readSafeInt(v, 'settings', 'dataVersion') };
    });
    await settings.put({ id: SETTINGS_ID, dataVersion: DATA_VERSION + 1 });
    const before = await adapter.countRecords();
    await expect(new VaultStore(reopen(name), key).load()).rejects.toBeInstanceOf(
      UnsupportedDataVersionError,
    );
    expect(await adapter.countRecords()).toBe(before);
  });

  it('con otra clave, load falla cerrado (CorruptDataError) sin tocar nada', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    const otherKey = await deriveKey('otra frase totalmente distinta', generateSalt(), KDF_ITERATIONS);
    await expect(new VaultStore(reopen(name), otherKey).load()).rejects.toBeInstanceOf(CorruptDataError);
    expect(await adapter.countRecords()).toBe(19);
  });
});

describe('VaultStore: escrituras', () => {
  it('crear un movimiento lo persiste y aparece en el snapshot (y se notifica)', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    let notified = 0;
    const unsubscribe = store.subscribe(() => {
      notified++;
    });
    const before = store.getSnapshot();
    const tx = await store.createTransaction(baseInput);
    expect(notified).toBe(1);
    expect(store.getSnapshot()).not.toBe(before);
    expect(before.transactions).toHaveLength(0);
    expect(store.getSnapshot().transactions).toStrictEqual([tx]);
    unsubscribe();

    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect(other.getSnapshot().transactions).toStrictEqual([tx]);
  });

  it('editar y borrar un movimiento', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const tx = await store.createTransaction(baseInput);
    const edited = await store.updateTransaction(tx.id, { ...baseInput, amountMinor: 5, note: 'x' });
    expect(edited.id).toBe(tx.id);
    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect(other.getSnapshot().transactions).toStrictEqual([edited]);
    await store.deleteTransaction(tx.id);
    expect(store.getSnapshot().transactions).toHaveLength(0);
    expect(await codeOf(store.deleteTransaction(tx.id))).toBe('not-found');
  });

  it('si la transacción del adapter falla, el snapshot no cambia ni se notifica', async () => {
    const { adapter } = freshDb();
    const flaky = new FlakyAdapter(adapter);
    const store = new VaultStore(flaky, key);
    await store.load();
    const before = store.getSnapshot();
    let notified = 0;
    store.subscribe(() => {
      notified++;
    });
    flaky.failTransactions = true;
    await expect(store.createTransaction(baseInput)).rejects.toThrow('falla simulada');
    await expect(store.createAccount({ name: 'Nueva', type: 'bank', currency: 'ARS' })).rejects.toThrow();
    expect(store.getSnapshot()).toBe(before);
    expect(notified).toBe(0);
    // Y el store sigue usable cuando vuelve a andar.
    flaky.failTransactions = false;
    await store.createTransaction(baseInput);
    expect(store.getSnapshot().transactions).toHaveLength(1);
  });

  it('escrituras concurrentes no pisan el snapshot ni duplican nombres', async () => {
    const { adapter } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const results = await Promise.allSettled([
      store.createAccount({ name: 'Ahorros', type: 'bank', currency: 'USD' }),
      store.createAccount({ name: 'ahorros', type: 'bank', currency: 'USD' }),
      store.createTransaction(baseInput),
    ]);
    expect(results.map((r) => r.status)).toStrictEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(counts(store)).toStrictEqual([4, 15, 1]);
  });

  it('categoría usada: borrar -> in-use; archivar funciona y queda fuera de movimientos nuevos', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    await store.createTransaction(baseInput);
    expect(await codeOf(store.deleteCategory(groceriesId))).toBe('in-use');
    expect(await codeOf(store.deleteAccount(cashId))).toBe('in-use');
    await store.archiveCategory(groceriesId);
    expect(store.getSnapshot().categories.find((c) => c.id === groceriesId)?.archived).toBe(true);
    expect(await codeOf(store.createTransaction(baseInput))).toBe('archived-category');

    const reloaded = new VaultStore(reopen(name), key);
    await reloaded.load();
    expect(reloaded.getSnapshot().categories.find((c) => c.id === groceriesId)?.archived).toBe(true);
  });

  it('crear, renombrar, archivar y borrar cuentas y categorías sin uso', async () => {
    const { adapter } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const account = await store.createAccount({ name: 'Ahorros', type: 'bank', currency: 'USD' });
    await store.renameAccount(account.id, 'Ahorros USD');
    expect(store.getSnapshot().accounts.find((a) => a.id === account.id)?.name).toBe('Ahorros USD');
    await store.deleteAccount(account.id);
    expect(counts(store)[0]).toBe(3);
    const category = await store.createCategory({ name: 'Mascotas', icon: '🐶', kind: 'expense' });
    await store.renameCategory(category.id, 'Perro');
    await store.archiveCategory(category.id);
    await store.deleteCategory(category.id);
    expect(counts(store)[1]).toBe(15);
    expect(await codeOf(store.renameAccount(account.id, 'x'))).toBe('not-found');
  });

  it('currency-mismatch contra la cuenta', async () => {
    const { adapter } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    expect(await codeOf(store.createTransaction({ ...baseInput, currency: 'USD' }))).toBe('currency-mismatch');
  });
});

describe('VaultStore: nada en claro', () => {
  it('en la base cruda no aparecen nombres de categoría ni notas', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    await store.createTransaction(baseInput);

    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      expect(rows).toHaveLength(20);
      const json = JSON.stringify(rows);
      for (const secret of ['Supermercado', 'Efectivo', 'Mercado Pago', 'Sueldo', 'Día', '123456']) {
        expect(json).not.toContain(secret);
      }
      for (const row of rows) {
        expect(Object.keys(row).sort()).toStrictEqual(['ciphertext', 'id', 'iv', 'store']);
      }
    } finally {
      raw.close();
    }
  });
});
