// VaultStore con presupuestos (docs/PLAN-F10.md). Datos inventados: montos redondos.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import {
  DEFAULT_CATEGORIES,
  InvalidEntityError,
  SETTINGS_ID,
  ValidationError,
  isRecord,
  readString,
} from '../domain';
import type { BudgetInput, ValidationCode } from '../domain';
import { DexieAdapter, EncryptedRepo } from '../storage';
import type { StorageAdapter } from '../storage';
import { CorruptDataError } from './errors';
import { DATA_VERSION, VaultStore } from './vault-store';

let key: CryptoKey;
beforeAll(async () => {
  key = await deriveKey('una frase larga para las pruebas', generateSalt(), KDF_ITERATIONS);
});

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function freshDb(): { adapter: DexieAdapter; name: string } {
  const name = `budgets-store-${String(Date.now())}-${String(counter++)}`;
  const entry = { adapter: new DexieAdapter(name), name };
  opened.push(entry);
  return entry;
}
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

const NOW = new Date('2026-12-15T15:00:00Z');


async function openStore(): Promise<{ store: VaultStore; adapter: DexieAdapter; name: string }> {
  const { adapter, name } = freshDb();
  const store = new VaultStore(adapter, key);
  await store.load();
  return { store, adapter, name };
}

async function reload(name: string): Promise<VaultStore> {
  const other = new VaultStore(reopen(name), key);
  await other.load();
  return other;
}
const superId = DEFAULT_CATEGORIES.find((c) => c.name === 'Supermercado')?.id ?? '';
const sueldoId = DEFAULT_CATEGORIES.find((c) => c.kind === 'income')?.id ?? '';
const superInput: BudgetInput = { scope: { kind: 'category', categoryId: superId }, currency: 'ARS', amountMinor: 40_000_000 };
const JAN = new Date('2027-01-05T15:00:00Z');

describe('VaultStore: presupuestos (F10)', () => {
  it('crear, cambiar el monto en otro mes y volver a abrir: todo igual', async () => {
    const { store, name } = await openStore();
    const budget = await store.createBudget(superInput, NOW);
    expect(budget.limits).toStrictEqual([{ from: '2026-12', amountMinor: 40_000_000 }]);
    const same = await store.setBudgetAmount(budget.id, 45_000_000, NOW);
    expect(same.limits).toStrictEqual([{ from: '2026-12', amountMinor: 45_000_000 }]);
    const next = await store.setBudgetAmount(budget.id, 50_000_000, JAN);
    expect(next.limits).toHaveLength(2);
    const total = await store.createBudget({ scope: { kind: 'total' }, currency: 'USD', amountMinor: 100_000 }, NOW);
    const other = await reload(name);
    const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);
    expect([...other.getSnapshot().budgets].sort(byId)).toStrictEqual([next, total].sort(byId));
  });

  it('con el mismo monto vigente no escribe', async () => {
    const { store, adapter } = await openStore();
    const budget = await store.createBudget(superInput, NOW);
    const original = adapter.transaction.bind(adapter);
    let writes = 0;
    adapter.transaction = (ops): Promise<void> => {
      writes += 1;
      return original(ops);
    };
    expect(await store.setBudgetAmount(budget.id, 40_000_000, JAN)).toBe(store.getSnapshot().budgets[0]);
    expect(writes).toBe(0);
  });

  it('borrar un presupuesto se lleva su historia; uno que no existe da not-found', async () => {
    const { store, name } = await openStore();
    const budget = await store.createBudget(superInput, NOW);
    await store.setBudgetAmount(budget.id, 50_000_000, JAN);
    await store.deleteBudget(budget.id);
    expect(store.getSnapshot().budgets).toStrictEqual([]);
    expect((await reload(name)).getSnapshot().budgets).toStrictEqual([]);
    expect(await codeOf(store.deleteBudget(budget.id))).toBe('not-found');
    expect(await codeOf(store.setBudgetAmount(budget.id, 1, NOW))).toBe('not-found');
  });

  it('los errores del dominio llegan como ValidationError', async () => {
    const { store } = await openStore();
    await store.createBudget(superInput, NOW);
    expect(await codeOf(store.createBudget(superInput, NOW))).toBe('duplicate-budget');
    expect(
      await codeOf(store.createBudget({ ...superInput, scope: { kind: 'category', categoryId: sueldoId } }, NOW)),
    ).toBe('invalid-budget');
    expect(await codeOf(store.createBudget({ ...superInput, amountMinor: 0 }, NOW))).toBe('invalid-amount');
  });

  it('deleteCategory con un presupuesto da in-use', async () => {
    const { store } = await openStore();
    const category = await store.createCategory({ name: 'Mascotas inventadas', icon: '🐶', kind: 'expense' });
    const budget = await store.createBudget({ ...superInput, scope: { kind: 'category', categoryId: category.id } }, NOW);
    expect(await codeOf(store.deleteCategory(category.id))).toBe('in-use');
    await store.deleteBudget(budget.id);
    await store.deleteCategory(category.id);
    expect(store.getSnapshot().categories.some((c) => c.id === category.id)).toBe(false);
  });

  it('atomicidad: si el adapter falla, el snapshot no cambia', async () => {
    const { store, adapter } = await openStore();
    const budget = await store.createBudget(superInput, NOW);
    const before = store.getSnapshot();
    const original = adapter.transaction.bind(adapter);
    adapter.transaction = (): Promise<void> => Promise.reject(new Error('disco lleno'));
    await expect(store.createBudget({ scope: { kind: 'total' }, currency: 'ARS', amountMinor: 1 }, NOW)).rejects.toThrow('disco lleno');
    await expect(store.setBudgetAmount(budget.id, 1, JAN)).rejects.toThrow('disco lleno');
    await expect(store.deleteBudget(budget.id)).rejects.toThrow('disco lleno');
    adapter.transaction = original;
    expect(store.getSnapshot()).toBe(before);
  });

  it('una bóveda v9 carga, migra a la 10, conserva claves desconocidas y queda con budgets: []', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 9, futuro: { x: 1 } });
    const store = await reload(name);
    expect(store.getSnapshot().budgets).toStrictEqual([]);
    const after = await readSettings(adapter);
    expect(after['dataVersion']).toBe(DATA_VERSION);
    expect(DATA_VERSION).toBe(11);
    expect(after['futuro']).toStrictEqual({ x: 1 });
  });

  it('invariante: presupuestos guardados con dataVersion menor que 10 → CorruptDataError', async () => {
    const { store, adapter, name } = await openStore();
    await store.createBudget(superInput, NOW);
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 9 });
    await expect(new VaultStore(reopen(name), key).load()).rejects.toThrow(CorruptDataError);
    expect((await readSettings(adapter))['dataVersion']).toBe(9);
  });

  it('las claves desconocidas se conservan al cambiar el monto', async () => {
    const { store, adapter, name } = await openStore();
    const budget = await store.createBudget(superInput, NOW);
    await anyRepo(adapter, 'budgets').put({ ...budget, futuro: [1], scope: { ...budget.scope, futuroScope: 2 } });
    const other = await reload(name);
    const saved = await other.setBudgetAmount(budget.id, 1_000, JAN);
    expect(saved).toMatchObject({ futuro: [1], scope: { futuroScope: 2 } });
  });

  it('en la base cruda no aparecen el monto ni la categoría', async () => {
    const { store, name } = await openStore();
    await store.createBudget({ ...superInput, amountMinor: 12_345_678 }, NOW);
    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      const json = JSON.stringify(rows.filter((row) => row['store'] === 'budgets'));
      for (const secret of ['12345678', superId, 'limits', 'amountMinor', 'category']) expect(json).not.toContain(secret);
      expect(rows.some((row) => row['store'] === 'budgets')).toBe(true);
    } finally {
      raw.close();
    }
  });
});
