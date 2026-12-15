import { describe, expect, it } from 'vitest';
import type { Account } from './account';
import type { Card } from './card';
import type { Category } from './category';
import { daysBetween, parseLocalDate, yearlyDate } from './dates';
import type { LocalDate } from './dates';
import { ValidationError } from './errors';
import { matchCandidates } from './reconcile';
import type { MpRow } from './mp-report';
import {
  MAX_DUE_PER_RULE,
  advanceRule,
  createRule,
  dueOccurrences,
  firstPeriodFrom,
  occurrenceDate,
  parseRule,
  pauseRule,
  resumeRule,
  similarTransactions,
  skipOverdue,
  updateRule,
} from './recurring';
import type { RecurringRule, RuleInput } from './recurring';
import type { Transaction, TransactionContext } from './transaction';
import { parseTransaction } from './transaction';
import { InvalidEntityError } from './validation';

// Datos inventados.
const d = (text: string): LocalDate => parseLocalDate(text);
const cash: Account = { id: 'a1', name: 'Efectivo', type: 'cash', currency: 'ARS', archived: false };
const archivedAccount: Account = { ...cash, id: 'a2', name: 'Vieja', archived: true };
const card: Card = { id: 'k1', name: 'Tarjeta', closingDay: 28, dueDay: 8, archived: false, overrides: [] };
const rent: Category = { id: 'c1', name: 'Vivienda', icon: '🏠', kind: 'expense', archived: false };
const salary: Category = { id: 'c2', name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
const ctx: TransactionContext = { accounts: [cash, archivedAccount], cards: [card], categories: [rent, salary] };
const TODAY = d('2026-12-14');

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.code;
    throw error;
  }
  return undefined;
}

const monthlyInput: RuleInput = {
  template: { amountMinor: 100_00, currency: 'ARS', categoryId: 'c1', note: ' Alquiler ', source: { kind: 'account', accountId: 'a1' } },
  frequency: 'monthly',
  day: 31,
  startDate: '2026-11-01',
};

function monthly(overrides: Partial<RecurringRule> = {}): RecurringRule {
  return { ...createRule('r1', monthlyInput, ctx, TODAY), ...overrides };
}

describe('días 29 a 31', () => {
  it('el 31 se ajusta al largo del mes (bisiesto y no)', () => {
    const s = { frequency: 'monthly', day: 31 } as const;
    expect(occurrenceDate(s, '2027-02')).toBe('2027-02-28');
    expect(occurrenceDate(s, '2028-02')).toBe('2028-02-29');
    expect(occurrenceDate(s, '2027-04')).toBe('2027-04-30');
    expect(occurrenceDate(s, '2027-06')).toBe('2027-06-30');
    expect(occurrenceDate(s, '2027-01')).toBe('2027-01-31');
  });

  it('el 29 y el 30 en febrero', () => {
    expect(occurrenceDate({ frequency: 'monthly', day: 29 }, '2027-02')).toBe('2027-02-28');
    expect(occurrenceDate({ frequency: 'monthly', day: 29 }, '2028-02')).toBe('2028-02-29');
    expect(occurrenceDate({ frequency: 'monthly', day: 30 }, '2028-02')).toBe('2028-02-29');
  });

  it('anual del 29 de febrero: el 28 en un año no bisiesto', () => {
    const s = { frequency: 'yearly', day: 29, month: 2 } as const;
    expect(occurrenceDate(s, '2027')).toBe('2027-02-28');
    expect(occurrenceDate(s, '2028')).toBe('2028-02-29');
    expect(yearlyDate(2026, 13, 1)).toBeNull();
  });

  it('un período de otra frecuencia no tiene fecha', () => {
    expect(occurrenceDate({ frequency: 'monthly', day: 5 }, '2027')).toBeNull();
    expect(occurrenceDate({ frequency: 'yearly', day: 5, month: 3 }, '2027-03')).toBeNull();
  });

  it('la regla del 31 propone fin de noviembre (30) y fin de diciembre (31)', () => {
    const rule = monthly();
    expect(dueOccurrences(rule, d('2026-12-31'))).toStrictEqual([
      { period: '2026-11', date: '2026-11-30' },
      { period: '2026-12', date: '2026-12-31' },
    ]);
  });
});

describe('vencimiento', () => {
  it('vence el mismo día, no el día anterior', () => {
    const rule = createRule('r', { ...monthlyInput, day: 10, startDate: '2026-12-01' }, ctx, TODAY);
    expect(dueOccurrences(rule, d('2026-12-09'))).toStrictEqual([]);
    expect(dueOccurrences(rule, d('2026-12-10'))).toStrictEqual([{ period: '2026-12', date: '2026-12-10' }]);
  });

  it('"Desde" posterior al día del mes empieza el mes siguiente', () => {
    expect(firstPeriodFrom({ frequency: 'monthly', day: 5 }, d('2026-12-14'))).toBe('2027-01');
    expect(firstPeriodFrom({ frequency: 'monthly', day: 14 }, d('2026-12-14'))).toBe('2026-12');
    expect(firstPeriodFrom({ frequency: 'yearly', day: 1, month: 3 }, d('2026-12-14'))).toBe('2027');
  });

  it('doble apertura: la misma lista dos veces, y nada se escribe', () => {
    const rule = monthly();
    expect(dueOccurrences(rule, TODAY)).toStrictEqual(dueOccurrences(rule, TODAY));
    expect(dueOccurrences(rule, TODAY)).toStrictEqual([{ period: '2026-11', date: '2026-11-30' }]);
  });

  it('una regla pausada no propone', () => {
    expect(dueOccurrences(pauseRule(monthly()), TODAY)).toStrictEqual([]);
  });

  it('atrasados en orden, con tope por regla', () => {
    const rule = createRule('r', { ...monthlyInput, day: 1, startDate: '2026-01-01' }, ctx, TODAY);
    const due = dueOccurrences(rule, TODAY);
    expect(due.map((o) => o.period)).toStrictEqual(
      ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'].map((m) => `2026-${m}`),
    );
    expect(dueOccurrences(rule, d('2030-01-01'))).toHaveLength(MAX_DUE_PER_RULE);
  });
});

describe('crear y validar', () => {
  it('normaliza la nota y arranca en el primer período desde "Desde"', () => {
    const rule = monthly();
    expect(rule.template.note).toBe('Alquiler');
    expect(rule.nextPeriod).toBe('2026-11');
    expect(rule.paused).toBe(false);
    expect(parseRule(JSON.parse(JSON.stringify(rule)))).toStrictEqual(rule);
  });

  it('"Desde" como mucho 12 meses atrás', () => {
    expect(codeOf(() => createRule('r', { ...monthlyInput, startDate: '2025-12-13' }, ctx, TODAY))).toBe(
      'invalid-recurring',
    );
    expect(codeOf(() => createRule('r', { ...monthlyInput, startDate: '2025-12-14' }, ctx, TODAY))).toBeUndefined();
    expect(codeOf(() => createRule('r', { ...monthlyInput, startDate: '2026-02-30' }, ctx, TODAY))).toBe('invalid-date');
  });

  it('día, mes y frecuencia', () => {
    expect(codeOf(() => createRule('r', { ...monthlyInput, day: 0 }, ctx, TODAY))).toBe('invalid-recurring');
    expect(codeOf(() => createRule('r', { ...monthlyInput, day: 32 }, ctx, TODAY))).toBe('invalid-recurring');
    expect(codeOf(() => createRule('r', { ...monthlyInput, month: 3 }, ctx, TODAY))).toBe('invalid-recurring');
    expect(codeOf(() => createRule('r', { ...monthlyInput, frequency: 'yearly' }, ctx, TODAY))).toBe('invalid-recurring');
    const yearly = createRule('r', { ...monthlyInput, frequency: 'yearly', day: 10, month: 3 }, ctx, TODAY);
    expect(yearly.nextPeriod).toBe('2027');
  });

  it('con tarjeta: solo gastos en un pago, en ARS o USD', () => {
    const onCard = { kind: 'card', cardId: 'k1', installments: 1 } as const;
    const usd = createRule('r', { ...monthlyInput, template: { ...monthlyInput.template, currency: 'USD', source: onCard } }, ctx, TODAY);
    expect(usd.template.currency).toBe('USD');
    const installments = { ...monthlyInput.template, source: { ...onCard, installments: 3 } };
    expect(codeOf(() => createRule('r', { ...monthlyInput, template: installments }, ctx, TODAY))).toBe('invalid-recurring');
    const income = { ...monthlyInput.template, categoryId: 'c2', source: onCard };
    expect(codeOf(() => createRule('r', { ...monthlyInput, template: income }, ctx, TODAY))).toBe('invalid-recurring');
  });

  it('las reglas de un movimiento: moneda de la cuenta y nada archivado', () => {
    const usdOnCash = { ...monthlyInput.template, currency: 'USD' as const };
    expect(codeOf(() => createRule('r', { ...monthlyInput, template: usdOnCash }, ctx, TODAY))).toBe('currency-mismatch');
    const archived = { ...monthlyInput.template, source: { kind: 'account', accountId: 'a2' } as const };
    expect(codeOf(() => createRule('r', { ...monthlyInput, template: archived }, ctx, TODAY))).toBe('archived-account');
  });

  it('parseRule: falla cerrada y conserva claves desconocidas', () => {
    const raw = { ...JSON.parse(JSON.stringify(monthly())), futuro: 1 } as Record<string, unknown>;
    expect(parseRule(raw)).toMatchObject({ futuro: 1 });
    expect(() => parseRule({ ...raw, nextPeriod: '2026' })).toThrow(InvalidEntityError);
    expect(() => parseRule({ ...raw, month: 3 })).toThrow(InvalidEntityError);
    expect(() => parseRule({ ...raw, day: 32 })).toThrow(InvalidEntityError);
    expect(() => parseRule({ ...raw, paused: 'no' })).toThrow(InvalidEntityError);
  });
});

describe('resolver, pausar y editar', () => {
  it('advanceRule: solo el primer período vencido; el segundo intento da recurring-stale', () => {
    const rule = monthly();
    const next = advanceRule(rule, '2026-11', TODAY);
    expect(next.nextPeriod).toBe('2026-12');
    expect(codeOf(() => advanceRule(next, '2026-11', TODAY))).toBe('recurring-stale');
    expect(codeOf(() => advanceRule(next, '2026-12', TODAY))).toBe('recurring-stale'); // vence el 31
    expect(codeOf(() => advanceRule(pauseRule(rule), '2026-11', TODAY))).toBe('recurring-stale');
  });

  it('saltear los atrasados deja solo el último vencido', () => {
    const rule = createRule('r', { ...monthlyInput, day: 1, startDate: '2026-06-01' }, ctx, TODAY);
    expect(skipOverdue(rule, TODAY).nextPeriod).toBe('2026-12');
    const upToDate = createRule('r', { ...monthlyInput, day: 20, startDate: '2026-12-01' }, ctx, TODAY);
    expect(skipOverdue(upToDate, TODAY)).toBe(upToDate);
  });

  it('reanudar no propone los meses de la pausa', () => {
    const rule = createRule('r', { ...monthlyInput, day: 1, startDate: '2026-06-01' }, ctx, TODAY);
    expect(resumeRule(pauseRule(rule), TODAY).nextPeriod).toBe('2027-01');
    expect(resumeRule(pauseRule(rule), d('2026-12-01')).nextPeriod).toBe('2026-12');
  });

  it('editar el día conserva el período: no se duplica', () => {
    const rule = monthly({ nextPeriod: '2026-12' });
    const edited = updateRule(rule, { ...monthlyInput, day: 10 }, ctx, TODAY);
    expect(edited.nextPeriod).toBe('2026-12');
    expect(dueOccurrences(edited, TODAY)).toStrictEqual([{ period: '2026-12', date: '2026-12-10' }]);
  });

  it('editar no cambia la frecuencia, y un "Desde" posterior adelanta el cursor', () => {
    const rule = monthly();
    expect(codeOf(() => updateRule(rule, { ...monthlyInput, frequency: 'yearly', month: 1 }, ctx, TODAY))).toBe(
      'invalid-recurring',
    );
    expect(updateRule(rule, { ...monthlyInput, startDate: '2027-02-01' }, ctx, TODAY).nextPeriod).toBe('2027-02');
    expect(updateRule(rule, { ...monthlyInput, startDate: '2026-10-01' }, ctx, TODAY).nextPeriod).toBe('2026-11');
  });

  it('una regla con la cuenta archivada se puede editar sin cambiarla', () => {
    const rule = monthly();
    const archivedCtx = { ...ctx, accounts: [{ ...cash, archived: true }] };
    expect(updateRule(rule, { ...monthlyInput, template: { ...monthlyInput.template, amountMinor: 5 } }, archivedCtx, TODAY).template.amountMinor).toBe(5);
  });
});

function tx(id: string, date: string, overrides: Partial<Transaction> = {}): Transaction {
  return {
    id,
    date: d(date),
    amountMinor: 100_00,
    currency: 'ARS',
    categoryId: 'c1',
    note: '',
    source: { kind: 'account', accountId: 'a1' },
    ...overrides,
  };
}

describe('con F9 (decisión 8)', () => {
  it('similarTransactions: misma categoría y moneda a ±3 días, sin los cargados por una regla', () => {
    const rule = monthly();
    const found = similarTransactions(rule, d('2026-11-30'), [
      tx('cerca', '2026-12-02', { amountMinor: 1 }),
      tx('lejos', '2026-12-04'),
      tx('usd', '2026-11-30', { currency: 'USD' }),
      tx('otra', '2026-11-30', { categoryId: 'c2' }),
      tx('propio', '2026-11-30', { recurringRuleId: 'r1' }),
      tx('otraRegla', '2026-11-30', { recurringRuleId: 'r2' }),
      tx('mismo', '2026-11-29'),
    ]);
    expect(found.map((t) => t.id)).toStrictEqual(['mismo', 'cerca']);
  });

  it('matchCandidates: ±3 días para un movimiento de una regla, ±1 para uno común', () => {
    const row = { date: d('2026-12-10'), direction: 'out', amountMinor: 100_00 } as MpRow;
    const found = matchCandidates(
      row,
      [tx('comun', '2026-12-12'), tx('regla', '2026-12-13', { recurringRuleId: 'r1' }), tx('cerca', '2026-12-11')],
      [rent, salary],
      new Set(),
    );
    expect(found.map((t) => t.id)).toStrictEqual(['cerca', 'regla']);
    expect(daysBetween(d('2026-12-31'), d('2027-01-02'))).toBe(2);
  });

  it('parseTransaction acepta recurringRuleId y rechaza uno vacío', () => {
    expect(parseTransaction(tx('t', '2026-12-01', { recurringRuleId: 'r1' })).recurringRuleId).toBe('r1');
    expect(() => parseTransaction({ ...tx('t', '2026-12-01'), recurringRuleId: '' })).toThrow(InvalidEntityError);
  });
});
