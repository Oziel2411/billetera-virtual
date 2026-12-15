// VaultStore con reglas recurrentes (docs/PLAN-F5.md). Datos inventados.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  InvalidEntityError,
  SETTINGS_ID,
  ValidationError,
  dueOccurrences,
  isRecord,
  readString,
  todayIn,
} from '../domain';
import type { RuleInput, ValidationCode } from '../domain';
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
  const name = `recurring-store-${String(Date.now())}-${String(counter++)}`;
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

const cashId = DEFAULT_ACCOUNTS[0]?.id ?? '';
const expenseId = DEFAULT_CATEGORIES.find((c) => c.kind === 'expense')?.id ?? '';
const NOW = new Date('2026-12-14T15:00:00Z');
const TODAY = todayIn(NOW);

const rent: RuleInput = {
  template: {
    amountMinor: 35_000_000,
    currency: 'ARS',
    categoryId: expenseId,
    note: 'Alquiler inventado',
    source: { kind: 'account', accountId: cashId },
  },
  frequency: 'monthly',
  day: 31,
  startDate: '2026-10-01',
};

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

describe('VaultStore: reglas recurrentes (F5)', () => {
  it('crear, confirmar con otro monto, saltear y volver a abrir: todo igual', async () => {
    const { store, name } = await openStore();
    const rule = await store.createRule(rent, NOW);
    expect(dueOccurrences(rule, TODAY).map((o) => o.period)).toStrictEqual(['2026-10', '2026-11']);

    const tx = await store.confirmOccurrence(rule.id, '2026-10', { amountMinor: 36_000_000, date: '2026-10-31', note: 'Alquiler inventado' }, NOW);
    expect(tx).toMatchObject({ date: '2026-10-31', amountMinor: 36_000_000, recurringRuleId: rule.id });
    await store.skipOccurrence(rule.id, '2026-11', NOW);

    const saved = store.getSnapshot().recurringRules[0];
    expect(saved).toMatchObject({ nextPeriod: '2026-12', template: { amountMinor: 36_000_000 } });
    if (saved === undefined) throw new Error('falta la regla');
    expect(dueOccurrences(saved, TODAY)).toStrictEqual([]);

    const other = await reload(name);
    expect(other.getSnapshot().recurringRules).toStrictEqual(store.getSnapshot().recurringRules);
    expect(other.getSnapshot().transactions).toStrictEqual(store.getSnapshot().transactions);
  });

  it('doble apertura y doble toque: un solo movimiento', async () => {
    const { store, name } = await openStore();
    const rule = await store.createRule(rent, NOW);
    const input = { amountMinor: 1, date: '2026-10-31', note: '' };
    const [first, second] = await Promise.allSettled([
      store.confirmOccurrence(rule.id, '2026-10', input, NOW),
      store.confirmOccurrence(rule.id, '2026-10', input, NOW),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(second.status === 'rejected' && second.reason instanceof ValidationError && second.reason.code).toBe(
      'recurring-stale',
    );
    // Abrir la app de nuevo no genera nada: lo vencido se calcula.
    const other = await reload(name);
    const reopenedRule = other.getSnapshot().recurringRules[0];
    if (reopenedRule === undefined) throw new Error('falta la regla');
    expect(dueOccurrences(reopenedRule, TODAY).map((o) => o.period)).toStrictEqual(['2026-11']);
    expect(other.getSnapshot().transactions).toHaveLength(1);
  });

  it('borrar el movimiento de una regla no vuelve a proponer el período', async () => {
    const { store } = await openStore();
    const rule = await store.createRule(rent, NOW);
    const tx = await store.confirmOccurrence(rule.id, '2026-10', { amountMinor: 1, date: '2026-10-31', note: '' }, NOW);
    await store.deleteTransaction(tx.id);
    const after = store.getSnapshot().recurringRules[0];
    if (after === undefined) throw new Error('falta la regla');
    expect(dueOccurrences(after, TODAY).map((o) => o.period)).toStrictEqual(['2026-11']);
  });

  it('atomicidad: si el adapter falla, ni el movimiento ni el cursor cambian', async () => {
    const { store, adapter } = await openStore();
    const rule = await store.createRule(rent, NOW);
    const before = store.getSnapshot();
    const original = adapter.transaction.bind(adapter);
    adapter.transaction = (): Promise<void> => Promise.reject(new Error('disco lleno'));
    await expect(
      store.confirmOccurrence(rule.id, '2026-10', { amountMinor: 1, date: '2026-10-31', note: '' }, NOW),
    ).rejects.toThrow('disco lleno');
    adapter.transaction = original;
    expect(store.getSnapshot()).toBe(before);
  });

  it('cuenta archivada: no se confirma, pero se saltea; y no se borra', async () => {
    const { store } = await openStore();
    const rule = await store.createRule(rent, NOW);
    expect(await codeOf(store.deleteAccount(cashId))).toBe('in-use');
    expect(await codeOf(store.deleteCategory(expenseId))).toBe('in-use');
    await store.archiveAccount(cashId);
    expect(await codeOf(store.confirmOccurrence(rule.id, '2026-10', { amountMinor: 1, date: '2026-10-31', note: '' }, NOW))).toBe(
      'archived-account',
    );
    expect(await codeOf(store.skipOccurrence(rule.id, '2026-10', NOW))).toBeUndefined();
  });

  it('una tarjeta usada por una regla no se borra', async () => {
    const { store } = await openStore();
    const card = await store.createCard({ name: 'Tarjeta inventada', closingDay: 28, dueDay: 8 });
    await store.createRule(
      { ...rent, template: { ...rent.template, currency: 'USD', source: { kind: 'card', cardId: card.id, installments: 1 } } },
      NOW,
    );
    expect(await codeOf(store.deleteCard(card.id))).toBe('in-use');
  });

  it('pausar, reanudar, saltear los atrasados, editar y borrar', async () => {
    const { store, name } = await openStore();
    const rule = await store.createRule({ ...rent, day: 1, startDate: '2026-06-01' }, NOW);
    expect((await store.skipOverdue(rule.id, NOW)).nextPeriod).toBe('2026-12');
    await store.pauseRule(rule.id);
    expect((await store.resumeRule(rule.id, new Date('2027-03-10T15:00:00Z'))).nextPeriod).toBe('2027-04');
    const edited = await store.updateRule(rule.id, { ...rent, day: 15, startDate: '2026-06-01', template: { ...rent.template, note: 'Otro nombre' } }, NOW);
    expect(edited).toMatchObject({ day: 15, nextPeriod: '2027-04', template: { note: 'Otro nombre' } });
    expect((await reload(name)).getSnapshot().recurringRules).toStrictEqual([edited]);
    await store.deleteRule(rule.id);
    expect(store.getSnapshot().recurringRules).toStrictEqual([]);
  });

  it('borrar la regla deja sus movimientos', async () => {
    const { store } = await openStore();
    const rule = await store.createRule(rent, NOW);
    await store.confirmOccurrence(rule.id, '2026-10', { amountMinor: 1, date: '2026-10-31', note: '' }, NOW);
    await store.deleteRule(rule.id);
    expect(store.getSnapshot().transactions).toHaveLength(1);
  });

  it('una bóveda v5 carga, migra a la versión actual y conserva claves desconocidas', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 5, futuro: { x: 1 } });
    const store = await reload(name);
    expect(store.getSnapshot().recurringRules).toStrictEqual([]);
    const after = await readSettings(adapter);
    expect(after['dataVersion']).toBe(DATA_VERSION);
    expect(after['futuro']).toStrictEqual({ x: 1 });
  });

  it('invariante: reglas guardadas con dataVersion menor que 6 → CorruptDataError', async () => {
    const { store, adapter, name } = await openStore();
    await store.createRule(rent, NOW);
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 5 });
    await expect(new VaultStore(reopen(name), key).load()).rejects.toBeInstanceOf(CorruptDataError);
    expect((await readSettings(adapter))['dataVersion']).toBe(5);
  });

  it('en la base cruda no aparecen la nota ni la frecuencia', async () => {
    const { store, name } = await openStore();
    await store.createRule(rent, NOW);
    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      const json = JSON.stringify(rows);
      for (const secret of ['Alquiler inventado', 'monthly', '35000000', 'nextPeriod']) expect(json).not.toContain(secret);
      expect(rows.some((row) => row['store'] === 'recurringRules')).toBe(true);
    } finally {
      raw.close();
    }
  });
});
