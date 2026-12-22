import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  classifyRows,
  parseMpReport,
  SETTINGS_ID,
  monthOf,
  parseLocalDate,
  ValidationError,
  readSafeInt,
  readString,
  isRecord,
  InvalidEntityError,
} from '../domain';
import type { MpRow, TransactionInput, ValidationCode, YearMonth } from '../domain';
import { SAMPLE_REPORT, mpReportText } from '../domain/mp-report.fixture';
import { DexieAdapter, EncryptedRepo, isUuid } from '../storage';
import type { EncryptedRecord, StorageAdapter, VaultMeta, WriteOp } from '../storage';
import { CorruptDataError, ImportBatchError, UnsupportedDataVersionError } from './errors';
import { DATA_VERSION, VaultStore } from './vault-store';
import type { VaultSnapshot } from './vault-store';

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
  source: { kind: 'account', accountId: cashId },
  note: 'Supermercado Día',
};

function counts(store: VaultStore): [number, number, number] {
  const s = store.getSnapshot();
  return [s.accounts.length, s.categories.length, s.transactions.length];
}

/** Repo sin validación de forma, para leer y escribir registros de prueba. */
function anyRepo(adapter: StorageAdapter, store: string): EncryptedRepo<Record<string, unknown> & { id: string }> {
  return new EncryptedRepo(adapter, key, store, (v: unknown) => {
    if (!isRecord(v)) throw new InvalidEntityError(store, 'root');
    return { ...v, id: readString(v, store, 'id') };
  });
}

async function readSettings(adapter: StorageAdapter): Promise<Record<string, unknown>> {
  const found = await anyRepo(adapter, 'settings').get(SETTINGS_ID);
  if (found === undefined) throw new Error('falta settings');
  return found;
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
  replaceVault(meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void> {
    return this.inner.replaceVault(meta, records);
  }
  getAllRecords(): Promise<EncryptedRecord[]> {
    return this.inner.getAllRecords();
  }
  swapVault(expected: VaultMeta, meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void> {
    return this.inner.swapVault(expected, meta, records);
  }
  updateMeta(expected: VaultMeta, next: VaultMeta): Promise<void> {
    return this.inner.updateMeta(expected, next);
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

describe('VaultStore: tarjetas, cuotas, pagos y versiones de datos', () => {
  const ym = (text: string): YearMonth => monthOf(parseLocalDate(`${text}-01`));
  const visa = { name: 'Visa Galicia', closingDay: 28, dueDay: 8 };

  /** `getAll` no garantiza el orden de inserción: se compara ordenado por id. */
  const byId = (snapshot: VaultSnapshot): VaultSnapshot => {
    const sort = <T extends { readonly id: string }>(items: readonly T[]): T[] =>
      [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
    return {
      ...snapshot,
      accounts: sort(snapshot.accounts),
      categories: sort(snapshot.categories),
      cards: sort(snapshot.cards),
      transactions: sort(snapshot.transactions),
      cardPayments: sort(snapshot.cardPayments),
      importRows: sort(snapshot.importRows),
    };
  };

  /** Lo guardado tiene que volver igual al abrir de nuevo: el desbloqueo falla cerrado. */
  async function expectRoundTrip(store: VaultStore, name: string): Promise<void> {
    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect(byId(other.getSnapshot())).toStrictEqual(byId(store.getSnapshot()));
  }

  it('una bóveda nueva siembra la versión actual (11) y los mismos 19 registros', async () => {
    const { adapter } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    expect(await adapter.countRecords()).toBe(19);
    expect(store.getSnapshot().cards).toStrictEqual([]);
    expect(store.getSnapshot().cardPayments).toStrictEqual([]);
    expect(store.getSnapshot().recurringRules).toStrictEqual([]);
    expect(store.getSnapshot().goals).toStrictEqual([]);
    expect(store.getSnapshot().budgets).toStrictEqual([]);
    expect(store.getSnapshot().credits).toStrictEqual([]);
    expect(DATA_VERSION).toBe(11);
    expect((await readSettings(adapter))['dataVersion']).toBe(11);
  });

  it('ida y vuelta: crear, renombrar, cambiar días, archivar y borrar tarjetas', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard(visa);
    await expectRoundTrip(store, name);
    await store.renameCard(card.id, 'Visa');
    await expectRoundTrip(store, name);
    await store.setCardDays(card.id, { closingDay: 5, dueDay: 15 }, new Date('2026-12-10T12:00:00Z'));
    await expectRoundTrip(store, name);
    expect(store.getSnapshot().cards[0]?.closingDay).toBe(5);
    await store.archiveCard(card.id);
    await expectRoundTrip(store, name);
    expect(store.getSnapshot().cards[0]?.archived).toBe(true);
    await store.deleteCard(card.id);
    await expectRoundTrip(store, name);
    expect(store.getSnapshot().cards).toHaveLength(0);
    expect(await codeOf(store.deleteCard(card.id))).toBe('not-found');
  });

  it('ida y vuelta: corregir y quitar las fechas de un resumen', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard(visa);
    await store.setStatementDates(card.id, ym('2026-12'), '2027-01-02', '2027-01-12');
    await expectRoundTrip(store, name);
    expect(store.getSnapshot().cards[0]?.overrides).toHaveLength(1);
    expect(await codeOf(store.setStatementDates(card.id, ym('2026-12'), '2027-02-02', '2027-02-12'))).toBe('invalid-statement-dates');
    await store.clearStatementDates(card.id, ym('2026-12'));
    await expectRoundTrip(store, name);
    expect(store.getSnapshot().cards[0]?.overrides).toHaveLength(0);
  });

  it('ida y vuelta: compras con tarjeta en ARS y en USD; la tarjeta con compras no se borra', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard(visa);
    const source = { kind: 'card', cardId: card.id, installments: 1 } as const;
    const ars = await store.createTransaction({ ...baseInput, source });
    const usd = await store.createTransaction({ ...baseInput, source, currency: 'USD', amountMinor: 2500 });
    await expectRoundTrip(store, name);
    const reloaded = new VaultStore(reopen(name), key);
    await reloaded.load();
    expect(byId(reloaded.getSnapshot()).transactions).toStrictEqual(byId(store.getSnapshot()).transactions);
    expect(reloaded.getSnapshot().transactions).toHaveLength(2);
    expect(reloaded.getSnapshot().transactions.map((t) => t.currency).sort()).toStrictEqual(['ARS', 'USD']);
    expect([ars.id, usd.id].sort()).toStrictEqual(reloaded.getSnapshot().transactions.map((t) => t.id).sort());
    expect(await codeOf(store.deleteCard(card.id))).toBe('in-use');
    expect(await codeOf(store.deleteAccount(cashId))).toBeUndefined();
    await store.archiveCard(card.id);
    expect(await codeOf(store.createTransaction({ ...baseInput, source }))).toBe('archived-card');
  });

  it('compra con tarjeta inexistente -> unknown-card', async () => {
    const { adapter } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const source = { kind: 'card', cardId: 'no-existe', installments: 1 } as const;
    expect(await codeOf(store.createTransaction({ ...baseInput, source }))).toBe('unknown-card');
  });

  it('setCardDays no mueve los resúmenes cerrados con compras', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard(visa);
    const source = { kind: 'card', cardId: card.id, installments: 1 } as const;
    await store.createTransaction({ ...baseInput, source, date: '2026-10-20' });
    await store.setCardDays(card.id, { closingDay: 5, dueDay: 15 }, new Date('2026-12-10T12:00:00Z'));
    expect(store.getSnapshot().cards[0]?.overrides.map((o) => o.period)).toStrictEqual(['2026-09', '2026-10', '2026-11']);
    await expectRoundTrip(store, name);
  });

  it('ida y vuelta: compras en 3 y 12 cuotas, en ARS y USD, conservan installments', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard(visa);
    const three = { kind: 'card', cardId: card.id, installments: 3 } as const;
    const twelve = { kind: 'card', cardId: card.id, installments: 12 } as const;
    await store.createTransaction({ ...baseInput, source: three, amountMinor: 10_000_000 });
    await store.createTransaction({ ...baseInput, source: twelve, currency: 'USD', amountMinor: 120_001 });
    await expectRoundTrip(store, name);
    const reloaded = new VaultStore(reopen(name), key);
    await reloaded.load();
    const installments = reloaded
      .getSnapshot()
      .transactions.map((t) => (t.source.kind === 'card' ? t.source.installments : 0))
      .sort((a, b) => a - b);
    expect(installments).toStrictEqual([3, 12]);
    expect(await codeOf(store.createTransaction({ ...baseInput, source: { ...three, installments: 73 } }))).toBe(
      'invalid-installments',
    );
  });

  it('una bóveda v2 con compras de F4a (sin installments) carga con 1, migra a la versión actual y conserva claves desconocidas', async () => {
    const { adapter, name } = freshDb();
    const seeded = new VaultStore(adapter, key);
    await seeded.load();
    const card = await seeded.createCard(visa);
    const settings = anyRepo(adapter, 'settings');
    await settings.put({ id: SETTINGS_ID, dataVersion: 2, futuro: { x: 1 } });
    await anyRepo(adapter, 'transactions').put({
      id: '99999999-9999-4999-8999-999999999999',
      date: '2026-11-30',
      amountMinor: 5000,
      currency: 'ARS',
      categoryId: groceriesId,
      note: 'Forma de F4a',
      source: { kind: 'card', cardId: card.id, extra: 'x' },
    });
    expect((await readSettings(adapter))['dataVersion']).toBe(2);

    const store = new VaultStore(reopen(name), key);
    await store.load();
    expect(store.getSnapshot().transactions[0]?.source).toStrictEqual({
      kind: 'card',
      cardId: card.id,
      extra: 'x',
      installments: 1,
    });
    const after = await readSettings(adapter);
    expect(after['dataVersion']).toBe(DATA_VERSION);
    expect(after['futuro']).toStrictEqual({ x: 1 });
    await expectRoundTrip(store, name);
  });

  /** Una bóveda v1 (como la dejó F3): settings con dataVersion 1 y una clave desconocida. */
  async function makeV1Vault(adapter: DexieAdapter): Promise<void> {
    const seeded = new VaultStore(adapter, key);
    await seeded.load();
    const settings = anyRepo(adapter, 'settings');
    await settings.put({ id: SETTINGS_ID, dataVersion: 1, futuro: { x: 1 } });
    const transactions = anyRepo(adapter, 'transactions');
    await transactions.put({
      id: '88888888-8888-4888-8888-888888888888',
      date: '2026-11-30',
      amountMinor: 123456,
      currency: 'ARS',
      categoryId: groceriesId,
      note: 'Forma de F3',
      source: { kind: 'account', accountId: cashId },
    });
  }

  it('una bóveda v1 con movimientos de F3 carga igual y migra settings a la versión actual conservando claves', async () => {
    const { adapter, name } = freshDb();
    await makeV1Vault(adapter);
    expect((await readSettings(adapter))['dataVersion']).toBe(1);

    const store = new VaultStore(reopen(name), key);
    await store.load();
    expect(store.getSnapshot().transactions).toHaveLength(1);
    expect(store.getSnapshot().transactions[0]?.source).toStrictEqual({ kind: 'account', accountId: cashId });
    expect(store.getSnapshot().cards).toStrictEqual([]);

    const settings = await readSettings(adapter);
    expect(settings['dataVersion']).toBe(DATA_VERSION);
    expect(settings['futuro']).toStrictEqual({ x: 1 });
    await expectRoundTrip(store, name);
  });

  it('si la migración falla, load lanza y settings sigue en v1 (nada de la versión nueva en disco)', async () => {
    const { adapter, name } = freshDb();
    await makeV1Vault(adapter);
    const flaky = new FlakyAdapter(reopen(name));
    flaky.failTransactions = true;
    const store = new VaultStore(flaky, key);
    await expect(store.load()).rejects.toThrow('falla simulada');
    expect(store.getSnapshot().cards).toStrictEqual([]);
    expect((await readSettings(adapter))['dataVersion']).toBe(1);
  });

  const cardSource = (cardId: string) => ({ kind: 'card', cardId, installments: 1 }) as const;

  it('ida y vuelta: crear y borrar pagos en ARS, en USD y en pesos de una deuda en USD', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard(visa);
    const base = { cardId: card.id, statement: '2026-12', date: '2027-01-05' };
    const inArs = await store.createPayment({ ...base, debtCurrency: 'ARS', appliedMinor: 150_000 });
    await expectRoundTrip(store, name);
    const inUsd = await store.createPayment({ ...base, debtCurrency: 'USD', appliedMinor: 2_500 });
    const inPesos = await store.createPayment({
      ...base,
      debtCurrency: 'USD',
      appliedMinor: 10_000,
      conversion: { paidArsMinor: 12_345_000, rateMinor: 123_450, dollarType: 'mep' },
    });
    await expectRoundTrip(store, name);

    const reloaded = new VaultStore(reopen(name), key);
    await reloaded.load();
    const payments = byId(reloaded.getSnapshot()).cardPayments;
    expect(payments).toHaveLength(3);
    expect(payments).toStrictEqual(byId(store.getSnapshot()).cardPayments);
    expect(payments.find((p) => p.id === inArs.id)).toStrictEqual(inArs);
    expect(payments.find((p) => p.id === inUsd.id)?.conversion).toBeUndefined();
    expect(payments.find((p) => p.id === inPesos.id)?.conversion).toStrictEqual({
      paidArsMinor: 12_345_000,
      rateMinor: 123_450,
      dollarType: 'mep',
    });

    await store.deletePayment(inUsd.id);
    await expectRoundTrip(store, name);
    expect(store.getSnapshot().cardPayments.map((p) => p.id).sort()).toStrictEqual([inArs.id, inPesos.id].sort());
    await store.deletePayment(inArs.id);
    await store.deletePayment(inPesos.id);
    await expectRoundTrip(store, name);
    expect(store.getSnapshot().cardPayments).toHaveLength(0);
    expect(await codeOf(store.deletePayment(inArs.id))).toBe('not-found');
  });

  it('un pago inválido o de una tarjeta inexistente no escribe nada', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard(visa);
    const input = { cardId: card.id, statement: '2026-12', date: '2027-01-05', debtCurrency: 'ARS', appliedMinor: 100 } as const;
    expect(await codeOf(store.createPayment({ ...input, appliedMinor: 0 }))).toBe('invalid-payment');
    expect(await codeOf(store.createPayment({ ...input, cardId: 'no-existe' }))).toBe('unknown-card');
    expect(store.getSnapshot().cardPayments).toHaveLength(0);
    await expectRoundTrip(store, name);
  });

  it('con pagos: la tarjeta no se borra (se archiva) y el resumen queda fijo', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard(visa);
    await store.createTransaction({ ...baseInput, source: cardSource(card.id), date: '2026-12-10' });
    const payment = await store.createPayment({
      cardId: card.id,
      statement: '2026-12',
      date: '2027-01-05',
      debtCurrency: 'ARS',
      appliedMinor: 100,
    });
    expect(await codeOf(store.setStatementDates(card.id, ym('2026-12'), '2027-01-02', '2027-01-12'))).toBe('statement-paid');
    expect(await codeOf(store.setStatementDates(card.id, ym('2026-11'), '2026-11-27', '2026-12-07'))).toBe('statement-paid');
    expect(await codeOf(store.clearStatementDates(card.id, ym('2026-12')))).toBe('statement-paid');
    expect(await codeOf(store.setCardDays(card.id, { closingDay: 5, dueDay: 15 }, new Date('2026-12-10T12:00:00Z')))).toBe('statement-paid');
    expect(await codeOf(store.deleteCard(card.id))).toBe('in-use');
    await store.archiveCard(card.id);
    // Con la tarjeta archivada todavía se puede registrar un pago.
    await store.createPayment({ cardId: card.id, statement: '2026-12', date: '2027-01-06', debtCurrency: 'ARS', appliedMinor: 50 });

    await store.deletePayment(payment.id);
    expect(await codeOf(store.setStatementDates(card.id, ym('2026-12'), '2027-01-02', '2027-01-12'))).toBe('statement-paid');
    expect(store.getSnapshot().cardPayments).toHaveLength(1);
    await expectRoundTrip(store, name);
  });

  it('una bóveda v3 (sin cardPayments) carga, migra a la versión actual y conserva claves desconocidas', async () => {
    const { adapter, name } = freshDb();
    const seeded = new VaultStore(adapter, key);
    await seeded.load();
    const card = await seeded.createCard(visa);
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 3, futuro: { x: 1 } });
    expect((await readSettings(adapter))['dataVersion']).toBe(3);

    const store = new VaultStore(reopen(name), key);
    await store.load();
    expect(store.getSnapshot().cardPayments).toStrictEqual([]);
    expect(store.getSnapshot().cards[0]?.id).toBe(card.id);
    const after = await readSettings(adapter);
    expect(after['dataVersion']).toBe(DATA_VERSION);
    expect(after['futuro']).toStrictEqual({ x: 1 });
    await expectRoundTrip(store, name);
    await store.createPayment({ cardId: card.id, statement: '2026-12', date: '2027-01-05', debtCurrency: 'ARS', appliedMinor: 100 });
    await expectRoundTrip(store, name);
  });

  it('invariante: pagos guardados con dataVersion menor que 4 -> CorruptDataError', async () => {
    const { adapter, name } = freshDb();
    const seeded = new VaultStore(adapter, key);
    await seeded.load();
    const card = await seeded.createCard(visa);
    await seeded.createPayment({ cardId: card.id, statement: '2026-12', date: '2027-01-05', debtCurrency: 'ARS', appliedMinor: 100 });
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 3 });
    const store = new VaultStore(reopen(name), key);
    await expect(store.load()).rejects.toBeInstanceOf(CorruptDataError);
    expect((await readSettings(adapter))['dataVersion']).toBe(3);
  });

  it('un pago guardado con forma inválida -> CorruptDataError y no se borra nada', async () => {
    const { adapter, name } = freshDb();
    const seeded = new VaultStore(adapter, key);
    await seeded.load();
    await anyRepo(adapter, 'cardPayments').put({ id: '77777777-7777-4777-8777-777777777777', cardId: 'x', appliedMinor: 0 });
    const before = await adapter.countRecords();
    const store = new VaultStore(reopen(name), key);
    await expect(store.load()).rejects.toBeInstanceOf(CorruptDataError);
    expect(await adapter.countRecords()).toBe(before);
  });

  it('en la base cruda no aparecen el nombre de la tarjeta ni los montos de un pago', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard({ name: 'Naranja Secreta', closingDay: 10, dueDay: 20 });
    await store.createPayment({
      cardId: card.id,
      statement: '2026-12',
      date: '2027-01-05',
      debtCurrency: 'USD',
      appliedMinor: 4_815_162,
      conversion: { paidArsMinor: 4_815_162_342, rateMinor: 98_765, dollarType: 'blue' },
    });
    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      expect(rows).toHaveLength(21);
      const json = JSON.stringify(rows);
      for (const secret of ['Naranja', '4815162', '98765']) {
        expect(json).not.toContain(secret);
      }
      expect(rows.some((row) => row['store'] === 'cardPayments')).toBe(true);
    } finally {
      raw.close();
    }
  });

  it('en la base cruda no aparece el nombre de una tarjeta', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    await store.createCard({ name: 'Naranja Secreta', closingDay: 10, dueDay: 20 });
    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      expect(rows).toHaveLength(20);
      expect(JSON.stringify(rows)).not.toContain('Naranja');
      expect(rows.some((row) => row['store'] === 'cards')).toBe(true);
    } finally {
      raw.close();
    }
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

describe('VaultStore: lastBackupOn (F8a)', () => {
  it('markBackup: otro VaultStore lee la misma fecha y dataVersion no cambia', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    expect(store.getSnapshot().lastBackupOn).toBeNull();
    let notified = 0;
    store.subscribe(() => {
      notified++;
    });
    // 02:30 UTC del 3 es todavía el 2 en Buenos Aires.
    await store.markBackup(new Date('2026-12-03T02:30:00Z'));
    expect(notified).toBe(1);
    expect(store.getSnapshot().lastBackupOn).toBe('2026-12-02');

    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect(other.getSnapshot().lastBackupOn).toBe('2026-12-02');
    const settings = await readSettings(adapter);
    expect(settings['lastBackupOn']).toBe('2026-12-02');
    expect(settings['dataVersion']).toBe(DATA_VERSION);
    expect((await other.exportData()).settings.lastBackupOn).toBe('2026-12-02');
  });

  it('markBackupOn guarda la fecha dada, y otro VaultStore la lee', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    await store.markBackupOn(parseLocalDate('2026-11-28'));
    expect(store.getSnapshot().lastBackupOn).toBe('2026-11-28');
    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect(other.getSnapshot().lastBackupOn).toBe('2026-11-28');
    expect((await readSettings(adapter))['dataVersion']).toBe(DATA_VERSION);
  });

  it('markBackup conserva las claves desconocidas de settings', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: DATA_VERSION, futuro: [1, 2] });
    const store = new VaultStore(reopen(name), key);
    await store.load();
    await store.markBackup(new Date('2026-12-10T12:00:00Z'));
    const settings = await readSettings(adapter);
    expect(settings['futuro']).toStrictEqual([1, 2]);
    expect(settings['lastBackupOn']).toBe('2026-12-10');
  });

  it('un settings sin lastBackupOn da null', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    expect(Object.hasOwn(await readSettings(adapter), 'lastBackupOn')).toBe(false);
    const store = new VaultStore(reopen(name), key);
    await store.load();
    expect(store.getSnapshot().lastBackupOn).toBeNull();
    expect(Object.hasOwn((await store.exportData()).settings, 'lastBackupOn')).toBe(false);
  });

  it('un lastBackupOn inválido da CorruptDataError y no se borra nada', async () => {
    for (const bad of ['2026-13-01', '02/12/2026', 20261202, null]) {
      const { adapter, name } = freshDb();
      await new VaultStore(adapter, key).load();
      await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: DATA_VERSION, lastBackupOn: bad });
      const before = await adapter.countRecords();
      const error = await new VaultStore(reopen(name), key).load().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CorruptDataError);
      if (error instanceof CorruptDataError) expect(error.collection).toBe('settings');
      expect(await adapter.countRecords()).toBe(before);
    }
  });
});

describe('VaultStore: dueNoticeDays (F11a)', () => {
  it('sin guardar nada son 5 días, y settings no lo lleva', async () => {
    const { adapter } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    expect(store.getSnapshot().dueNoticeDays).toBe(5);
    expect(Object.hasOwn(await readSettings(adapter), 'dueNoticeDays')).toBe(false);
  });

  it('setDueNoticeDays: otro VaultStore lo lee, y conserva la versión, lastBackupOn y las claves desconocidas', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: DATA_VERSION, futuro: [1, 2] });
    const store = new VaultStore(reopen(name), key);
    await store.load();
    await store.markBackupOn(parseLocalDate('2026-12-02'));
    await store.setDueNoticeDays(10);
    expect(store.getSnapshot().dueNoticeDays).toBe(10);
    const expected = { id: SETTINGS_ID, dataVersion: DATA_VERSION, futuro: [1, 2], lastBackupOn: '2026-12-02', dueNoticeDays: 10 };
    expect(await readSettings(adapter)).toStrictEqual(expected);

    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect(other.getSnapshot().dueNoticeDays).toBe(10);
    expect(other.getSnapshot().lastBackupOn).toBe('2026-12-02');
    expect((await other.exportData()).settings).toStrictEqual(expected);
  });

  it('solo acepta las opciones de Ajustes: si no, no guarda nada', async () => {
    const { adapter } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    for (const bad of [0, 4, -5, 5.5, Number.NaN]) {
      await expect(store.setDueNoticeDays(bad)).rejects.toBeInstanceOf(RangeError);
    }
    expect(store.getSnapshot().dueNoticeDays).toBe(5);
    expect(Object.hasOwn(await readSettings(adapter), 'dueNoticeDays')).toBe(false);
  });

  it('un valor guardado que no es un entero positivo da CorruptDataError; uno de otra versión se respeta', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    for (const bad of [0, 2.5, '5', null]) {
      await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: DATA_VERSION, dueNoticeDays: bad });
      await expect(new VaultStore(reopen(name), key).load()).rejects.toBeInstanceOf(CorruptDataError);
    }
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: DATA_VERSION, dueNoticeDays: 14 });
    const store = new VaultStore(reopen(name), key);
    await store.load();
    expect(store.getSnapshot().dueNoticeDays).toBe(14);
  });
});

describe('VaultStore: importación de Mercado Pago (F9)', () => {
  const mpAccountId = DEFAULT_ACCOUNTS.find((account) => account.name === 'Mercado Pago')?.id ?? '';
  const otherIncomeId = DEFAULT_CATEGORIES.find((category) => category.name === 'Otros ingresos')?.id ?? '';
  const report = parseMpReport(SAMPLE_REPORT);
  const classified = classifyRows(report, []);

  function pendingRow(sourceId: string): MpRow {
    const found = classified.pending.find((pending) => pending.row.sourceId === sourceId);
    if (found === undefined) throw new Error(`no está pendiente: ${sourceId}`);
    return found.row;
  }
  const qr = pendingRow('900000000001'); // salida de $ 1.500, 7/12 a las 00:30
  const online = pendingRow('900000000002'); // salida de $ 2.500,50, 5/12
  const transfer = pendingRow('900000000004'); // entrada por transferencia

  const byId = (snapshot: VaultSnapshot): VaultSnapshot => {
    const sort = <T extends { readonly id: string }>(items: readonly T[]): T[] =>
      [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
    return {
      ...snapshot,
      accounts: sort(snapshot.accounts),
      categories: sort(snapshot.categories),
      cards: sort(snapshot.cards),
      transactions: sort(snapshot.transactions),
      cardPayments: sort(snapshot.cardPayments),
      importRows: sort(snapshot.importRows),
    };
  };

  async function expectRoundTrip(store: VaultStore, name: string): Promise<void> {
    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect(byId(other.getSnapshot())).toStrictEqual(byId(store.getSnapshot()));
  }

  async function openStore(): Promise<{ store: VaultStore; adapter: DexieAdapter; name: string }> {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    return { store, adapter, name };
  }

  async function batchError(promise: Promise<unknown>): Promise<ImportBatchError> {
    const error = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    if (!(error instanceof ImportBatchError)) throw new Error('se esperaba ImportBatchError');
    return error;
  }

  it('ida y vuelta: categoría, ya lo cargué, ignorar, par anulado y rendimientos agrupados', async () => {
    const { store, name } = await openStore();
    const manual = await store.createTransaction({ ...baseInput, date: online.date, amountMinor: online.amountMinor, note: '' });
    const pair = classified.cancelledPairs[0];
    if (pair === undefined) throw new Error('falta el par anulado');

    const result = await store.importBatch({
      accountId: mpAccountId,
      decisions: [
        { kind: 'create', rows: [qr], categoryId: groceriesId, note: 'café' },
        { kind: 'match', row: online, transactionId: manual.id },
        { kind: 'ignore', rows: [transfer] },
        { kind: 'refunded', rows: [...pair] },
        { kind: 'create', rows: classified.yields, categoryId: otherIncomeId, note: '' },
      ],
    });
    expect(result).toStrictEqual({ rows: 7, created: 2 });

    const snapshot = store.getSnapshot();
    const created = snapshot.transactions.filter((tx) => tx.id !== manual.id);
    expect(created.find((tx) => tx.categoryId === groceriesId)).toMatchObject({
      date: '2026-12-07',
      amountMinor: 150000,
      currency: 'ARS',
      note: 'café',
      source: { kind: 'account', accountId: mpAccountId },
    });
    // Rendimientos: 12,34 + 10,00, con la fecha del último.
    expect(created.find((tx) => tx.categoryId === otherIncomeId)).toMatchObject({ amountMinor: 2234, date: '2026-12-05' });
    expect(snapshot.importRows.map((mark) => mark.decision).sort()).toStrictEqual([
      'ignored',
      'imported',
      'imported',
      'imported',
      'matched',
      'refunded',
      'refunded',
    ]);

    const again = classifyRows(report, snapshot.importRows);
    expect(again.pending).toStrictEqual([]);
    expect(again.yields).toStrictEqual([]);
    expect(again.cancelledPairs).toStrictEqual([]);
    expect(again.processed).toHaveLength(7);
    await expectRoundTrip(store, name);
  });

  it('una decisión inválida no guarda nada del lote y dice qué fila', async () => {
    const { store, name } = await openStore();
    const error = await batchError(
      store.importBatch({
        accountId: mpAccountId,
        decisions: [
          { kind: 'create', rows: [qr], categoryId: groceriesId, note: '' },
          { kind: 'create', rows: [online], categoryId: otherIncomeId, note: '' }, // ingreso para una salida
        ],
      }),
    );
    expect(error.row.key).toBe(online.key);
    expect(error.validation.code).toBe('unknown-category');
    expect(store.getSnapshot().transactions).toStrictEqual([]);
    expect(store.getSnapshot().importRows).toStrictEqual([]);
    await expectRoundTrip(store, name);
  });

  it('una cuenta archivada o en otra moneda no sirve, y no se guarda nada', async () => {
    const { store } = await openStore();
    await store.archiveAccount(mpAccountId);
    const error = await batchError(
      store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'create', rows: [qr], categoryId: groceriesId, note: '' }] }),
    );
    expect(error.validation.code).toBe('archived-account');
    const usd = await store.createAccount({ name: 'Dólares', type: 'bank', currency: 'USD' });
    const other = await batchError(
      store.importBatch({ accountId: usd.id, decisions: [{ kind: 'create', rows: [qr], categoryId: groceriesId, note: '' }] }),
    );
    expect(other.validation.code).toBe('currency-mismatch');
    expect(store.getSnapshot().importRows).toStrictEqual([]);
  });

  it('si la transacción del adapter falla, el snapshot no cambia', async () => {
    const { adapter } = freshDb();
    const flaky = new FlakyAdapter(adapter);
    const store = new VaultStore(flaky, key);
    await store.load();
    flaky.failTransactions = true;
    await expect(
      store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'create', rows: [qr], categoryId: groceriesId, note: '' }] }),
    ).rejects.toThrow('falla simulada');
    expect(store.getSnapshot().transactions).toStrictEqual([]);
    expect(store.getSnapshot().importRows).toStrictEqual([]);
  });

  it('una fila ya procesada o un movimiento ya vinculado dan already-imported', async () => {
    const { store } = await openStore();
    const manual = await store.createTransaction({ ...baseInput, date: online.date, amountMinor: online.amountMinor });
    await store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'ignore', rows: [qr] }] });
    const repeated = await batchError(
      store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'ignore', rows: [qr] }] }),
    );
    expect(repeated.validation.code).toBe('already-imported');

    await store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'match', row: online, transactionId: manual.id }] });
    const relinked = await batchError(
      store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'match', row: transfer, transactionId: manual.id }] }),
    );
    expect(relinked.validation.code).toBe('already-imported');
    expect(store.getSnapshot().importRows).toHaveLength(2);
  });

  it('borrar un movimiento importado libera sus filas: vuelven a pendientes, también las agrupadas', async () => {
    const { store, name } = await openStore();
    await store.importBatch({
      accountId: mpAccountId,
      decisions: [
        { kind: 'create', rows: [qr], categoryId: groceriesId, note: '' },
        { kind: 'create', rows: classified.yields, categoryId: otherIncomeId, note: '' },
      ],
    });
    const [qrTx, yieldTx] = [groceriesId, otherIncomeId].map((categoryId) =>
      store.getSnapshot().transactions.find((tx) => tx.categoryId === categoryId),
    );
    if (qrTx === undefined || yieldTx === undefined) throw new Error('faltan movimientos');

    await store.deleteTransaction(qrTx.id);
    expect(classifyRows(report, store.getSnapshot().importRows).pending.map((p) => p.row.key)).toContain(qr.key);
    await store.deleteTransaction(yieldTx.id);
    expect(classifyRows(report, store.getSnapshot().importRows).yields).toHaveLength(2);
    expect(store.getSnapshot().importRows).toStrictEqual([]);
    await expectRoundTrip(store, name);
  });

  it('volver a pendientes: con matched e ignored borra la marca y deja el movimiento; con imported, in-use', async () => {
    const { store, name } = await openStore();
    const manual = await store.createTransaction({ ...baseInput, date: online.date, amountMinor: online.amountMinor });
    await store.importBatch({
      accountId: mpAccountId,
      decisions: [
        { kind: 'match', row: online, transactionId: manual.id },
        { kind: 'ignore', rows: [transfer] },
        { kind: 'create', rows: [qr], categoryId: groceriesId, note: '' },
      ],
    });
    const markOf = (decision: string) => {
      const found = store.getSnapshot().importRows.find((mark) => mark.decision === decision);
      if (found === undefined) throw new Error(`falta ${decision}`);
      return found;
    };
    await store.unmarkImportRow(markOf('matched').id);
    await store.unmarkImportRow(markOf('ignored').id);
    expect(store.getSnapshot().transactions.map((tx) => tx.id)).toContain(manual.id);
    expect(await codeOf(store.unmarkImportRow(markOf('imported').id))).toBe('in-use');
    expect(store.getSnapshot().importRows.map((mark) => mark.decision)).toStrictEqual(['imported']);
    await expectRoundTrip(store, name);
  });

  it('anular el gasto: el reintegro de una compra importada borra el movimiento y marca las dos filas', async () => {
    const { store, name } = await openStore();
    const purchaseText = mpReportText([{ id: '900000000050', amount: '-7000.00', at: '2026-11-29T09:00:00.000-04:00' }]);
    const purchase = parseMpReport(purchaseText).rows[0];
    if (purchase === undefined) throw new Error('falta la compra');
    await store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'create', rows: [purchase], categoryId: groceriesId, note: '' }] });

    const refundReport = parseMpReport(
      mpReportText([{ id: '900000000050', type: 'REFUND', amount: '7000.00', at: '2026-12-08T09:00:00.000-04:00' }]),
    );
    const pending = classifyRows(refundReport, store.getSnapshot().importRows).pending[0];
    if (pending?.refundOf == null) throw new Error('el reintegro tendría que apuntar a la compra');
    await store.importBatch({
      accountId: mpAccountId,
      decisions: [{ kind: 'cancel-purchase', row: pending.row, purchaseMarkId: pending.refundOf.id }],
    });
    expect(store.getSnapshot().transactions).toStrictEqual([]);
    expect(store.getSnapshot().importRows.map((mark) => [mark.decision, mark.transactionId])).toStrictEqual([
      ['refunded', undefined],
      ['refunded', undefined],
    ]);
    expect(classifyRows(parseMpReport(purchaseText), store.getSnapshot().importRows).processed).toHaveLength(1);
    await expectRoundTrip(store, name);
  });

  it('anular con otro monto (reintegro parcial o compra editada) da invalid-amount y no borra nada', async () => {
    const { store, name } = await openStore();
    const purchase = parseMpReport(
      mpReportText([{ id: '900000000051', amount: '-7000.00', at: '2026-11-29T09:00:00.000-04:00' }]),
    ).rows[0];
    if (purchase === undefined) throw new Error('falta la compra');
    await store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'create', rows: [purchase], categoryId: groceriesId, note: '' }] });
    const refundReport = parseMpReport(
      mpReportText([{ id: '900000000051', type: 'REFUND', amount: '2000.00', at: '2026-12-08T09:00:00.000-04:00' }]),
    );
    const pending = classifyRows(refundReport, store.getSnapshot().importRows).pending[0];
    if (pending?.refundOf == null) throw new Error('el reintegro tendría que apuntar a la compra');
    const error = await batchError(
      store.importBatch({
        accountId: mpAccountId,
        decisions: [{ kind: 'cancel-purchase', row: pending.row, purchaseMarkId: pending.refundOf.id }],
      }),
    );
    expect(error.validation.code).toBe('invalid-amount');
    expect(store.getSnapshot().transactions).toHaveLength(1);
    expect(store.getSnapshot().importRows.map((mark) => mark.decision)).toStrictEqual(['imported']);
    await expectRoundTrip(store, name);
  });

  it('una bóveda v4 (sin importRows) carga, migra a la actual y conserva claves desconocidas', async () => {
    const { adapter, name } = freshDb();
    const seeded = new VaultStore(adapter, key);
    await seeded.load();
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 4, futuro: { x: 1 } });

    const store = new VaultStore(reopen(name), key);
    await store.load();
    expect(store.getSnapshot().importRows).toStrictEqual([]);
    const after = await readSettings(adapter);
    expect(after['dataVersion']).toBe(DATA_VERSION);
    expect(after['futuro']).toStrictEqual({ x: 1 });
    await store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'ignore', rows: [qr] }] });
    await expectRoundTrip(store, name);
  });

  it('invariante: filas importadas guardadas con dataVersion menor que 5 -> CorruptDataError', async () => {
    const { store, adapter, name } = await openStore();
    await store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'ignore', rows: [qr] }] });
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 4 });
    const other = new VaultStore(reopen(name), key);
    await expect(other.load()).rejects.toBeInstanceOf(CorruptDataError);
    expect((await readSettings(adapter))['dataVersion']).toBe(4);
  });

  it('en la base cruda no aparecen el SOURCE_ID ni la clave de una fila', async () => {
    const { store, name } = await openStore();
    await store.importBatch({ accountId: mpAccountId, decisions: [{ kind: 'ignore', rows: [qr] }] });
    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      const json = JSON.stringify(rows);
      for (const secret of ['900000000001', 'SETTLEMENT', 'mercadopago', 'ignored']) {
        expect(json).not.toContain(secret);
      }
      expect(rows.some((row) => row['store'] === 'importRows')).toBe(true);
    } finally {
      raw.close();
    }
  });
});
