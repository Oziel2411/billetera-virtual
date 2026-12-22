import { describe, expect, it } from 'vitest';
import type { VaultSnapshot } from '../app';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES } from '../domain';
import type { RecurringRule } from '../domain';
import { blockedReason, overdueText, scheduleText, sourceName } from './recurring-text';

// Datos inventados.
const cash = DEFAULT_ACCOUNTS[0];
const category = DEFAULT_CATEGORIES[0];
if (cash === undefined || category === undefined) throw new Error('faltan los valores por defecto');

const snapshot: VaultSnapshot = {
  accounts: DEFAULT_ACCOUNTS,
  categories: DEFAULT_CATEGORIES,
  cards: [],
  transactions: [],
  cardPayments: [],
  importRows: [],
  recurringRules: [],
  goals: [],
  budgets: [],
  credits: [],
  lastBackupOn: null,
  dueNoticeDays: 5,
};

const rule: RecurringRule = {
  id: 'r1',
  template: { amountMinor: 1, currency: 'ARS', categoryId: category.id, note: '', source: { kind: 'account', accountId: cash.id } },
  frequency: 'monthly',
  day: 5,
  startDate: '2026-12-01' as RecurringRule['startDate'],
  nextPeriod: '2026-12',
  paused: false,
};

describe('textos de las reglas recurrentes', () => {
  it('scheduleText: mensual, mensual del 29 al 31 y anual', () => {
    expect(scheduleText({ frequency: 'monthly', day: 5 })).toBe('Todos los meses, el día 5');
    expect(scheduleText({ frequency: 'monthly', day: 31 })).toBe('Todos los meses, el día 31 (o el último día del mes)');
    expect(scheduleText({ frequency: 'yearly', day: 10, month: 3 })).toBe('Todos los años, el 10 de marzo');
  });

  it('sourceName y blockedReason', () => {
    expect(sourceName(rule.template.source, snapshot)).toBe(cash.name);
    expect(sourceName({ kind: 'card', cardId: 'x', installments: 1 }, snapshot)).toBe('Tarjeta borrada');
    expect(blockedReason(rule, snapshot)).toBeNull();
    const archived = { ...snapshot, accounts: snapshot.accounts.map((a) => (a.id === cash.id ? { ...a, archived: true } : a)) };
    expect(blockedReason(rule, archived)).toBe('la cuenta está archivada.');
    expect(blockedReason({ ...rule, template: { ...rule.template, categoryId: 'x' } }, snapshot)).toBe('la categoría ya no existe.');
  });

  it('overdueText', () => {
    expect(overdueText(1)).toBe('Hay 1 período atrasado más.');
    expect(overdueText(3)).toBe('Hay 3 períodos atrasados más.');
  });
});
