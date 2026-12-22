// F8b (docs/PLAN-F8b.md §5, tests 1 a 5): un store en solo lectura nunca escribe en su adapter.
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, SETTINGS_ID } from '../domain';
import type { TransactionInput } from '../domain';
import { EncryptedRepo, MemoryAdapter } from '../storage';
import type { EncryptedRecord, StorageAdapter, VaultMeta, WriteOp } from '../storage';
import { CorruptDataError, ReadOnlyVaultError } from './errors';
import { DATA_VERSION, VaultStore } from './vault-store';
import type { VaultSettings } from './vault-store';

let key: CryptoKey;
beforeAll(async () => {
  // Una DEK cualquiera: estos tests no prueban el KDF.
  key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
});

const NOW = new Date('2026-12-15T15:00:00Z');
const cashId = DEFAULT_ACCOUNTS[0]?.id ?? '';
const groceriesId = DEFAULT_CATEGORIES[0]?.id ?? '';
const expense: TransactionInput = {
  date: '2026-12-10',
  amountMinor: 425000,
  currency: 'ARS',
  categoryId: groceriesId,
  source: { kind: 'account', accountId: cashId },
  note: 'Verdulería inventada',
};

/** Las escrituras del adapter: cada una se cuenta y lanza. Las lecturas van al `MemoryAdapter`. */
const WRITES = ['initMeta', 'put', 'delete', 'transaction', 'replaceVault', 'swapVault', 'updateMeta'] as const;

class SpyAdapter implements StorageAdapter {
  readonly writes: string[] = [];

  constructor(private readonly inner: MemoryAdapter) {}

  private refuse(name: string): Promise<never> {
    this.writes.push(name);
    return Promise.reject(new Error(`escritura en el adapter: ${name}`));
  }

  getMeta(): Promise<VaultMeta | undefined> {
    return this.inner.getMeta();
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
  getAllRecords(): Promise<EncryptedRecord[]> {
    return this.inner.getAllRecords();
  }
  initMeta(): Promise<void> {
    return this.refuse('initMeta');
  }
  put(): Promise<void> {
    return this.refuse('put');
  }
  delete(): Promise<void> {
    return this.refuse('delete');
  }
  transaction(): Promise<void> {
    return this.refuse('transaction');
  }
  replaceVault(): Promise<void> {
    return this.refuse('replaceVault');
  }
  swapVault(): Promise<void> {
    return this.refuse('swapVault');
  }
  updateMeta(): Promise<void> {
    return this.refuse('updateMeta');
  }
  close(): void {
    this.inner.close();
  }
}

/** Una bóveda en memoria con datos de todas las colecciones que se pueden cargar desde acá. */
async function vaultWithData(): Promise<MemoryAdapter> {
  const memory = new MemoryAdapter();
  const store = new VaultStore(memory, key);
  await store.load();
  const card = await store.createCard({ name: 'Tarjeta inventada', closingDay: 28, dueDay: 8 });
  await store.createTransaction(expense);
  await store.createTransaction({
    ...expense,
    amountMinor: 1200000,
    source: { kind: 'card', cardId: card.id, installments: 3 },
    note: 'Heladera en cuotas',
  });
  await store.createRule(
    {
      template: {
        amountMinor: 35000000,
        currency: 'ARS',
        categoryId: groceriesId,
        note: 'Alquiler inventado',
        source: { kind: 'account', accountId: cashId },
      },
      frequency: 'monthly',
      day: 31,
      startDate: '2026-12-01',
    },
    NOW,
  );
  await store.createGoal({ name: 'Viaje inventado', currency: 'ARS', targetMinor: 60000000, deadline: null }, 1000000, NOW);
  await store.markBackup(NOW);
  return memory;
}

async function readOnlyOver(memory: MemoryAdapter): Promise<{ store: VaultStore; spy: SpyAdapter }> {
  const spy = new SpyAdapter(memory);
  const store = new VaultStore(spy, key, { readOnly: true });
  await store.load();
  return { store, spy };
}

/**
 * Lo único que puede correr en solo lectura. `getSnapshot` y `subscribe` no están: son propiedades
 * de la instancia, no del prototipo. `seedIfNeeded` no escribe si hay `settings`, y sin él pasa por
 * `persist` (lo cubre el test de `load()` sin `settings`). Un método nuevo que no esté acá tiene
 * que lanzar `ReadOnlyVaultError`: una lectura nueva se agrega a propósito.
 */
const READS = new Set([
  'constructor',
  'load',
  'exportData',
  'whenIdle',
  'enqueueRead',
  'loadAll',
  'emit',
  'seedIfNeeded',
  // F11: auxiliares puros de los créditos. No escriben: calculan o arman operaciones que después van a `commit`.
  'creditMark',
  'deleteTransactionOps',
  'withoutTransaction',
  'creditsUnpaidBy',
  // Una sola ventana: `revoke` solo deja de aceptar escrituras; `loadNow` es el cuerpo de `load`.
  'revoke',
  'loadNow',
]);

/** Corre un método por su nombre y devuelve lo que lanzó (sincrónico o como promesa rechazada). */
async function failureOf(store: VaultStore, name: string, args: readonly unknown[]): Promise<unknown> {
  const method: unknown = Reflect.get(store, name);
  if (typeof method !== 'function') throw new Error(`${name} no es un método`);
  try {
    await Promise.resolve(Reflect.apply(method, store, args));
    return null;
  } catch (error) {
    return error;
  }
}

describe('VaultStore en solo lectura (F8b)', () => {
  it('ninguna escritura llega al adapter: todo método que no es una lectura da ReadOnlyVaultError', async () => {
    const memory = await vaultWithData();
    const before = memory.dump();
    const { store, spy } = await readOnlyOver(memory);
    const snapshot = store.getSnapshot();
    const card = snapshot.cards[0];
    const rule = snapshot.recurringRules[0];
    expect(card).toBeDefined();
    expect(rule).toBeDefined();
    const goal = snapshot.goals[0];
    expect(goal).toBeDefined();
    // F11: un crédito armado en memoria, con la forma que espera `saveCredit`.
    const credit = { id: '99999999-0000-4000-8000-000000000900', provider: 'Mercado Crédito', description: '', categoryId: 'x', currency: 'ARS', purchaseDate: '2026-12-01', installments: [{ number: 1, due: '2027-01-10', amountMinor: 100 }] };
    let notified = 0;
    store.subscribe(() => {
      notified++;
    });

    // Los auxiliares privados reciben algo con la forma que esperan; los públicos fallan antes.
    const special: Record<string, readonly unknown[]> = {
      saveCard: [card],
      saveRule: [rule],
      saveGoal: [goal],
      saveCredit: [credit],
      saveCreditPayment: [{ credit, transaction: snapshot.transactions[0] }, 'create'],
      commit: [[], (current: unknown) => current],
      persist: [[]],
      enqueue: [() => Promise.resolve()],
      // Calcula "hoy" antes de encolar: necesita una fecha de verdad.
      markBackup: [NOW],
    };
    const anyId = snapshot.transactions[0]?.id ?? '';
    const names = Object.getOwnPropertyNames(VaultStore.prototype).filter((name) => !READS.has(name));
    expect(names.length).toBeGreaterThan(25);
    for (const name of names) {
      const args = special[name] ?? [anyId, anyId, { ...expense }, NOW];
      expect(await failureOf(store, name, args), name).toBeInstanceOf(ReadOnlyVaultError);
    }

    expect(spy.writes).toStrictEqual([]);
    expect(store.getSnapshot()).toBe(snapshot);
    expect(notified).toBe(0);
    expect(memory.dump()).toStrictEqual(before);
  });

  it('cualquier commit da ReadOnlyVaultError, sea de la colección que sea (también las que agregue F6)', async () => {
    const { store, spy } = await readOnlyOver(await vaultWithData());
    const repo = new EncryptedRepo(new MemoryAdapter(), key, 'coleccionNueva', (value: unknown) => {
      if (typeof value !== 'object' || value === null) throw new Error('no es un objeto');
      return value as { id: string };
    });
    const ops: WriteOp[] = [
      await repo.preparePut({ id: '11111111-1111-4111-8111-111111111111' }),
      repo.prepareDelete('22222222-2222-4222-8222-222222222222'),
      { type: 'delete', store: 'transactions', id: '33333333-3333-4333-8333-333333333333' },
    ];
    for (const batch of [[], ops, ops.slice(0, 1), ops.slice(2)]) {
      expect(await failureOf(store, 'commit', [batch, (current: unknown) => current])).toBeInstanceOf(
        ReadOnlyVaultError,
      );
    }
    expect(spy.writes).toStrictEqual([]);
  });

  it('la guardia corre antes de validar: datos inválidos también dan ReadOnlyVaultError', async () => {
    const { store, spy } = await readOnlyOver(await vaultWithData());
    await expect(store.createTransaction({ ...expense, amountMinor: -1, categoryId: 'no-existe' })).rejects.toBeInstanceOf(
      ReadOnlyVaultError,
    );
    await expect(store.deleteTransaction('no-existe')).rejects.toBeInstanceOf(ReadOnlyVaultError);
    expect(spy.writes).toStrictEqual([]);
  });

  it('load() de una versión vieja migra solo en memoria: el adapter queda idéntico', async () => {
    const memory = await vaultWithData();
    // La bóveda pasa a decir dataVersion 5, sin reglas ni objetivos (empiezan en la 6 y la 7).
    const settingsRepo = new EncryptedRepo<VaultSettings>(memory, key, 'settings', (value) => value as VaultSettings);
    const rules = await memory.getAll('recurringRules');
    const goals = await memory.getAll('goals');
    await memory.transaction([
      await settingsRepo.preparePut({ id: SETTINGS_ID, dataVersion: 5 }),
      ...rules.map((record): WriteOp => ({ type: 'delete', store: 'recurringRules', id: record.id })),
      ...goals.map((record): WriteOp => ({ type: 'delete', store: 'goals', id: record.id })),
    ]);
    const before = memory.dump();

    const { store, spy } = await readOnlyOver(memory);
    expect((await store.exportData()).settings.dataVersion).toBe(DATA_VERSION);
    expect(store.getSnapshot().transactions).toHaveLength(2);
    expect(spy.writes).toStrictEqual([]);
    expect(memory.dump()).toStrictEqual(before);
  });

  it('F10: un backup v9 se abre con budgets: [] y sin escribir; los presupuestos no se pueden tocar', async () => {
    const memory = await vaultWithData();
    const settingsRepo = new EncryptedRepo<VaultSettings>(memory, key, 'settings', (value) => value as VaultSettings);
    await memory.transaction([await settingsRepo.preparePut({ id: SETTINGS_ID, dataVersion: 9 })]);
    const before = memory.dump();
    const { store, spy } = await readOnlyOver(memory);
    expect(store.getSnapshot().budgets).toStrictEqual([]);
    expect((await store.exportData()).settings.dataVersion).toBe(DATA_VERSION);
    const categoryId = DEFAULT_CATEGORIES[0]?.id ?? '';
    await expect(
      store.createBudget({ scope: { kind: 'category', categoryId }, currency: 'ARS', amountMinor: 100 }, NOW),
    ).rejects.toBeInstanceOf(ReadOnlyVaultError);
    await expect(store.setBudgetAmount('no-existe', 100, NOW)).rejects.toBeInstanceOf(ReadOnlyVaultError);
    await expect(store.deleteBudget('no-existe')).rejects.toBeInstanceOf(ReadOnlyVaultError);
    expect(spy.writes).toStrictEqual([]);
    expect(memory.dump()).toStrictEqual(before);
  });

  it('F11: un backup v10 se abre con credits: [] y sin escribir; los créditos no se pueden tocar', async () => {
    const memory = await vaultWithData();
    const settingsRepo = new EncryptedRepo<VaultSettings>(memory, key, 'settings', (value) => value as VaultSettings);
    await memory.transaction([await settingsRepo.preparePut({ id: SETTINGS_ID, dataVersion: 10 })]);
    const before = memory.dump();
    const { store, spy } = await readOnlyOver(memory);
    expect(store.getSnapshot().credits).toStrictEqual([]);
    expect((await store.exportData()).settings.dataVersion).toBe(DATA_VERSION);
    await expect(store.deleteCredit('no-existe')).rejects.toBeInstanceOf(ReadOnlyVaultError);
    await expect(store.payInstallments('no-existe', [1], { date: '2027-01-15', accountId: 'x' })).rejects.toBeInstanceOf(
      ReadOnlyVaultError,
    );
    expect(spy.writes).toStrictEqual([]);
    expect(memory.dump()).toStrictEqual(before);
  });

  it('load() sin settings: CorruptDataError, y no se siembra nada', async () => {
    const memory = new MemoryAdapter();
    const spy = new SpyAdapter(memory);
    const store = new VaultStore(spy, key, { readOnly: true });
    await expect(store.load()).rejects.toBeInstanceOf(CorruptDataError);
    expect(spy.writes).toStrictEqual([]);
    expect(await memory.countRecords()).toBe(0);
  });

  it('exportData y whenIdle funcionan en solo lectura', async () => {
    const { store } = await readOnlyOver(await vaultWithData());
    await expect(store.whenIdle()).resolves.toBeUndefined();
    const data = await store.exportData();
    expect(data.transactions).toHaveLength(2);
    expect(data.cards).toHaveLength(1);
    expect(data.recurringRules).toHaveLength(1);
  });

  it('sin readOnly, nada cambia: escribe como siempre', async () => {
    const memory = await vaultWithData();
    const store = new VaultStore(memory, key);
    await store.load();
    await store.createTransaction({ ...expense, note: 'Otro gasto inventado' });
    expect(store.getSnapshot().transactions).toHaveLength(3);
  });

  it('la lista de escrituras del espía cubre todas las del StorageAdapter', () => {
    const spy = new SpyAdapter(new MemoryAdapter());
    for (const name of WRITES) expect(typeof Reflect.get(spy, name), name).toBe('function');
  });
});
