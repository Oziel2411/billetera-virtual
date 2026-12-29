import { describe, expect, it } from 'vitest';
import { committedAfter, formatMoney, monthOf, monthSummary, parseLocalDate } from '../domain';
import type { Card, Category, Currency, DueItem, DueState, Transaction, TransactionSource } from '../domain';
import {
  balanceLabel,
  committedText,
  nextPayments,
  otherBalanceText,
  recentTransactions,
  splitMoney,
  startSummary,
  urgentDues,
} from './start-summary';

const SUPER: Category = { id: 'c-super', name: 'Súper', icon: '🛒', kind: 'expense', archived: false };
const SUELDO: Category = { id: 'c-sueldo', name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
const CATEGORIES = [SUPER, SUELDO];
const VISA: Card = { id: 'k-visa', name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };
const DEC = monthOf(parseLocalDate('2026-12-01'));
const JAN = monthOf(parseLocalDate('2027-01-01'));

const account: TransactionSource = { kind: 'account', accountId: 'a1' };
const visa = (installments: number): TransactionSource => ({ kind: 'card', cardId: VISA.id, installments });

function tx(
  id: string,
  date: string,
  amountMinor: number,
  categoryId: string,
  source: TransactionSource = account,
  currency: Currency = 'ARS',
): Transaction {
  return { id, date: parseLocalDate(date), amountMinor, currency, categoryId, note: '', source };
}

const money = (amountMinor: number, currency: Currency = 'ARS'): string => formatMoney({ amountMinor, currency });
const summaryOf = (transactions: readonly Transaction[]) =>
  startSummary(monthSummary(DEC, transactions, [VISA], CATEGORIES));

const income = tx('i', '2026-12-02', 100_000, SUELDO.id);
const expense = (amountMinor: number, currency: Currency = 'ARS'): Transaction =>
  tx(`e-${currency}`, '2026-12-03', amountMinor, SUPER.id, account, currency);

describe('startSummary', () => {
  it('queda plata, con el porcentaje gastado', () => {
    expect(summaryOf([income, expense(25_000)])).toEqual({
      main: { currency: 'ARS', state: 'left', amountMinor: 75_000, income: 100_000, expense: 25_000, percent: 25 },
      other: null,
    });
  });

  it('cero justo sigue siendo "te queda"', () => {
    expect(summaryOf([income, expense(100_000)]).main).toMatchObject({ state: 'left', amountMinor: 0, percent: 100 });
  });

  it('sin gastos, la barra en 0', () => {
    expect(summaryOf([income]).main).toMatchObject({ state: 'left', amountMinor: 100_000, percent: 0 });
  });

  it('sin ingresos, lo gastado y sin barra', () => {
    expect(summaryOf([expense(25_000)]).main).toMatchObject({ state: 'spent', amountMinor: 25_000, percent: null });
  });

  it('gastó de más: el saldo en positivo y la barra llena', () => {
    expect(summaryOf([income, expense(130_000)]).main).toMatchObject({
      state: 'over',
      amountMinor: 30_000,
      percent: 100,
    });
  });

  it('solo dólares: van en grande', () => {
    const result = summaryOf([expense(2_000, 'USD')]);
    expect(result.main).toMatchObject({ currency: 'USD', amountMinor: 2_000 });
    expect(result.other).toBeNull();
  });

  it('dos monedas, sin sumarlas', () => {
    const result = summaryOf([income, expense(25_000), expense(2_000, 'USD')]);
    expect(result.main).toMatchObject({ currency: 'ARS', amountMinor: 75_000, expense: 25_000 });
    expect(result.other).toMatchObject({ currency: 'USD', state: 'spent', amountMinor: 2_000 });
  });

  it('mes vacío', () => {
    expect(summaryOf([])).toEqual({ main: null, other: null });
  });
});

describe('textos del saldo', () => {
  const balance = { currency: 'USD', amountMinor: 2_000, income: 0, expense: 2_000, percent: null } as const;

  it('balanceLabel', () => {
    expect(balanceLabel({ ...balance, state: 'left' })).toBe('Te queda este mes');
    expect(balanceLabel({ ...balance, state: 'over' })).toBe('Te pasaste por');
    expect(balanceLabel({ ...balance, state: 'spent' })).toBe('Gastaste este mes');
  });

  it('otherBalanceText', () => {
    const usd = money(2_000, 'USD');
    expect(otherBalanceText({ ...balance, state: 'left' })).toBe(`En dólares: te queda ${usd}`);
    expect(otherBalanceText({ ...balance, state: 'over' })).toBe(`En dólares: te pasaste por ${usd}`);
    expect(otherBalanceText({ ...balance, state: 'spent' })).toBe(`En dólares: gastaste ${usd}`);
  });

  it('splitMoney: junta da lo mismo que formatMoney', () => {
    const cases: [number, Currency, string][] = [
      [60_565_000, 'ARS', ',00'],
      [123_456_789, 'ARS', ',89'],
      [0, 'ARS', ',00'],
      [5, 'ARS', ',05'],
      [2_050, 'USD', ',50'],
    ];
    for (const [amountMinor, currency, cents] of cases) {
      const parts = splitMoney(amountMinor, currency);
      expect(parts.cents).toBe(cents);
      expect(parts.whole + parts.cents).toBe(money(amountMinor, currency));
    }
  });
});

describe('committedText', () => {
  const purchase = tx('c', '2026-12-10', 30_000, SUPER.id, visa(3)); // dic, ene y feb
  const usd = tx('u', '2026-12-30', 2_000, SUPER.id, visa(1), 'USD'); // resumen de enero

  it('solo el mes que viene, no el total', () => {
    const committed = committedAfter([VISA], [purchase], DEC);
    expect(committed.total.ARS).toBe(20_000);
    expect(committedText(committed, JAN)).toBe(`En enero ya tenés ${money(10_000)} comprometidos`);
  });

  it('dos monedas', () => {
    const committed = committedAfter([VISA], [purchase, usd], DEC);
    expect(committedText(committed, JAN)).toBe(
      `En enero ya tenés ${money(10_000)} + ${money(2_000, 'USD')} comprometidos`,
    );
  });

  it('sin nada o sin mes que viene', () => {
    expect(committedText(committedAfter([VISA], [], DEC), JAN)).toBeNull();
    expect(committedText(committedAfter([VISA], [purchase], DEC), null)).toBeNull();
  });
});

function due(id: string, state: DueState): DueItem {
  return {
    kind: 'card',
    id,
    ref: '2026-12',
    date: parseLocalDate('2027-01-08'),
    amounts: { ARS: 1_000, USD: 0 },
    label: id,
    state,
    days: 0,
  };
}
const ids = (items: readonly DueItem[]): string[] => items.map((item) => item.id);

describe('vencimientos de Inicio', () => {
  it('urgentDues: lo vencido y lo por confirmar', () => {
    const items = [due('a', 'overdue'), due('b', 'confirm'), due('c', 'today'), due('d', 'soon'), due('e', 'later')];
    expect(ids(urgentDues(items))).toEqual(['a', 'b']);
  });

  it('nextPayments: no esconde nada que vence pronto', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((id) => due(id, 'soon'));
    expect(ids(nextPayments(items))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('nextPayments: completa hasta tres con lo que sigue', () => {
    const items = [due('a', 'soon'), ...['b', 'c', 'd', 'e'].map((id) => due(id, 'later'))];
    expect(ids(nextPayments(items))).toEqual(['a', 'b', 'c']);
  });

  it('nextPayments: sin lo vencido ni lo por confirmar', () => {
    const items = [due('a', 'overdue'), due('b', 'confirm'), due('c', 'today'), due('d', 'later')];
    expect(ids(nextPayments(items))).toEqual(['c', 'd']);
  });
});

describe('recentTransactions', () => {
  const today = parseLocalDate('2026-12-29');
  const list = [
    tx('b', '2026-12-20', 1, SUPER.id),
    tx('futuro', '2026-12-30', 1, SUPER.id),
    tx('hoy', '2026-12-29', 1, SUPER.id),
    tx('a', '2026-12-20', 1, SUPER.id),
    tx('viejo', '2026-12-01', 1, SUPER.id),
  ];

  it('ordena, desempata por id, deja afuera el futuro y corta', () => {
    const before = list.map((item) => item.id);
    expect(recentTransactions(list, today).map((item) => item.id)).toEqual(['hoy', 'a', 'b']);
    expect(recentTransactions(list, today, 10).map((item) => item.id)).toEqual(['hoy', 'a', 'b', 'viejo']);
    expect(list.map((item) => item.id)).toEqual(before);
  });
});
