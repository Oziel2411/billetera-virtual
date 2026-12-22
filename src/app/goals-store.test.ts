// VaultStore con objetivos de ahorro (docs/PLAN-F6.md). Datos inventados: montos redondos.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  INITIAL_NOTE,
  InvalidEntityError,
  SETTINGS_ID,
  ValidationError,
  goalProgress,
  isRecord,
  readString,
  todayIn,
} from '../domain';
import type { GoalInput, TransactionInput, ValidationCode } from '../domain';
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
  const name = `goals-store-${String(Date.now())}-${String(counter++)}`;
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
const TODAY = todayIn(NOW);

const trip: GoalInput = { name: 'Viaje inventado', currency: 'ARS', targetMinor: 70_000_000, deadline: '2027-06' };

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

describe('VaultStore: objetivos (F6)', () => {
  it('crear, aportar, retirar, editar y volver a abrir: todo igual', async () => {
    const { store, name } = await openStore();
    const goal = await store.createGoal(trip, 0, NOW);
    expect(goal.movements).toStrictEqual([]);
    await store.addGoalMovement(goal.id, { kind: 'deposit', amountMinor: 10_000_000, date: '2026-12-10', note: ' aguinaldo ' }, NOW);
    await store.addGoalMovement(goal.id, { kind: 'withdrawal', amountMinor: 2_000_000, date: '2026-12-12', note: '' }, NOW);
    const edited = await store.updateGoal(goal.id, { ...trip, name: 'Vacaciones inventadas', deadline: null }, NOW);
    expect(edited.deadline).toBeUndefined();
    expect(edited.movements.map((m) => m.note)).toStrictEqual(['aguinaldo', '']);
    expect(goalProgress(edited, TODAY)).toMatchObject({ savedMinor: 8_000_000, status: 'no-deadline' });
    expect((await reload(name)).getSnapshot().goals).toStrictEqual([edited]);
  });

  it('"Ya tenés ahorrado": el objetivo y su aporte del último día del mes anterior, en una sola escritura', async () => {
    const { store, adapter } = await openStore();
    const before = await adapter.countRecords();
    const goal = await store.createGoal(trip, 30_000_000, NOW);
    expect(await adapter.countRecords()).toBe(before + 1);
    expect(goal.movements).toHaveLength(1);
    expect(goal.movements[0]).toMatchObject({ kind: 'deposit', amountMinor: 30_000_000, date: '2026-11-30', note: INITIAL_NOTE });
    // Cuenta como lo de antes: el mensual sale de lo que falta en 7 meses, y este mes no hay nada.
    expect(goalProgress(goal, TODAY)).toMatchObject({ monthlyMinor: 5_714_300, thisMonthMinor: 0 });
  });

  it('terminar, reactivar y borrar; borrar un objetivo no toca los movimientos del Historial', async () => {
    const { store, name } = await openStore();
    const tx: TransactionInput = {
      date: '2026-12-01',
      amountMinor: 100_000,
      currency: 'ARS',
      categoryId: DEFAULT_CATEGORIES[0]?.id ?? '',
      source: { kind: 'account', accountId: DEFAULT_ACCOUNTS[0]?.id ?? '' },
      note: '',
    };
    await store.createTransaction(tx);
    const goal = await store.createGoal(trip, 10_000_000, NOW);
    expect((await store.archiveGoal(goal.id)).archived).toBe(true);
    expect(await codeOf(store.addGoalMovement(goal.id, { kind: 'deposit', amountMinor: 100, date: TODAY, note: '' }, NOW))).toBe(
      'archived-goal',
    );
    expect((await store.unarchiveGoal(goal.id)).archived).toBe(false);
    await store.deleteGoal(goal.id);
    expect(store.getSnapshot().goals).toStrictEqual([]);
    expect(store.getSnapshot().transactions).toHaveLength(1);
    const other = await reload(name);
    expect(other.getSnapshot().goals).toStrictEqual([]);
    expect(other.getSnapshot().transactions).toHaveLength(1);
    expect(await codeOf(store.deleteGoal(goal.id))).toBe('not-found');
  });

  it('borrar un movimiento; un retiro sin cubrir da goal-overdrawn y no cambia nada', async () => {
    const { store, name } = await openStore();
    const goal = await store.createGoal(trip, 0, NOW);
    const withDeposit = await store.addGoalMovement(goal.id, { kind: 'deposit', amountMinor: 5_000_000, date: '2026-12-01', note: '' }, NOW);
    const withWithdrawal = await store.addGoalMovement(goal.id, { kind: 'withdrawal', amountMinor: 3_000_000, date: '2026-12-02', note: '' }, NOW);
    const depositId = withDeposit.movements[0]?.id ?? '';
    expect(await codeOf(store.deleteGoalMovement(goal.id, depositId))).toBe('goal-overdrawn');
    expect(
      await codeOf(store.addGoalMovement(goal.id, { kind: 'withdrawal', amountMinor: 3_000_000, date: TODAY, note: '' }, NOW)),
    ).toBe('goal-overdrawn');
    expect(store.getSnapshot().goals).toStrictEqual([withWithdrawal]);
    const withdrawalId = withWithdrawal.movements[1]?.id ?? '';
    const after = await store.deleteGoalMovement(goal.id, withdrawalId);
    expect(after.movements.map((m) => m.id)).toStrictEqual([depositId]);
    expect((await reload(name)).getSnapshot().goals).toStrictEqual([after]);
  });

  it('nombre repetido entre los activos: duplicate-name', async () => {
    const { store } = await openStore();
    await store.createGoal(trip, 0, NOW);
    expect(await codeOf(store.createGoal({ ...trip, name: ' viaje INVENTADO ' }, 0, NOW))).toBe('duplicate-name');
  });

  it('atomicidad: si el adapter falla, el snapshot no cambia', async () => {
    const { store, adapter } = await openStore();
    const goal = await store.createGoal(trip, 0, NOW);
    const before = store.getSnapshot();
    const original = adapter.transaction.bind(adapter);
    adapter.transaction = (): Promise<void> => Promise.reject(new Error('disco lleno'));
    await expect(
      store.addGoalMovement(goal.id, { kind: 'deposit', amountMinor: 100, date: TODAY, note: '' }, NOW),
    ).rejects.toThrow('disco lleno');
    await expect(store.deleteGoal(goal.id)).rejects.toThrow('disco lleno');
    adapter.transaction = original;
    expect(store.getSnapshot()).toBe(before);
  });

  it('una bóveda v6 carga, migra a la versión actual y conserva claves desconocidas', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 6, futuro: { x: 1 } });
    const store = await reload(name);
    expect(store.getSnapshot().goals).toStrictEqual([]);
    const after = await readSettings(adapter);
    expect(after['dataVersion']).toBe(DATA_VERSION);
    expect(DATA_VERSION).toBe(11);
    expect(after['futuro']).toStrictEqual({ x: 1 });
  });

  it('invariante: objetivos guardados con dataVersion menor que 7 → CorruptDataError', async () => {
    const { store, adapter, name } = await openStore();
    await store.createGoal(trip, 0, NOW);
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 6 });
    await expect(new VaultStore(reopen(name), key).load()).rejects.toThrow(CorruptDataError);
    expect((await readSettings(adapter))['dataVersion']).toBe(6);
  });

  it('las claves desconocidas del objetivo y de sus movimientos se conservan al aportar', async () => {
    const { store, adapter, name } = await openStore();
    const goal = await store.createGoal(trip, 1_000_000, NOW);
    const first = goal.movements[0];
    if (first === undefined) throw new Error('falta el aporte');
    await anyRepo(adapter, 'goals').put({ ...goal, futuro: [1], movements: [{ ...first, futuroMov: 'x' }] });
    const other = await reload(name);
    const saved = await other.addGoalMovement(goal.id, { kind: 'deposit', amountMinor: 100, date: TODAY, note: '' }, NOW);
    expect(saved).toMatchObject({ futuro: [1] });
    expect(saved.movements[0]).toMatchObject({ futuroMov: 'x' });
  });

  it('en la base cruda no aparecen el nombre, los montos ni la nota', async () => {
    const { store, name } = await openStore();
    const goal = await store.createGoal(trip, 0, NOW);
    await store.addGoalMovement(goal.id, { kind: 'deposit', amountMinor: 12_300_000, date: TODAY, note: 'Nota inventada' }, NOW);
    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      const json = JSON.stringify(rows);
      for (const secret of ['Viaje inventado', 'Nota inventada', '70000000', '12300000', 'targetMinor', 'deposit']) {
        expect(json).not.toContain(secret);
      }
      expect(rows.some((row) => row['store'] === 'goals')).toBe(true);
    } finally {
      raw.close();
    }
  });
});
