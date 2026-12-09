import { describe, expect, it } from 'vitest';
import { groupByDay, monthTotals, parseLocalDate } from './index';
import type { Category, Currency, Transaction } from './index';

const EXPENSE: Category = { id: 'c-exp', name: 'Gasto', icon: '🛒', kind: 'expense', archived: false };
const INCOME: Category = { id: 'c-inc', name: 'Ingreso', icon: '💼', kind: 'income', archived: false };

function tx(id: string, date: string, amountMinor: number, currency: Currency, categoryId: string): Transaction {
  return {
    id,
    date: parseLocalDate(date),
    amountMinor,
    currency,
    categoryId,
    note: '',
    source: { kind: 'account', accountId: 'a1' },
  };
}

describe('groupByDay', () => {
  it('conserva el orden y agrupa aunque las fechas no vengan consecutivas', () => {
    const groups = groupByDay([
      tx('1', '2026-12-03', 100, 'ARS', 'c-exp'),
      tx('2', '2026-12-01', 100, 'ARS', 'c-exp'),
      tx('3', '2026-12-03', 100, 'ARS', 'c-exp'),
    ]);
    expect(groups.map((g) => g.date)).toEqual(['2026-12-03', '2026-12-01']);
    expect(groups[0]?.transactions.map((t) => t.id)).toEqual(['1', '3']);
    expect(groups[1]?.transactions.map((t) => t.id)).toEqual(['2']);
  });
});

describe('monthTotals', () => {
  it('separa gastos e ingresos y nunca mezcla monedas', () => {
    const totals = monthTotals(
      [
        tx('1', '2026-12-01', 1000, 'ARS', 'c-exp'),
        tx('2', '2026-12-01', 500, 'ARS', 'c-exp'),
        tx('3', '2026-12-01', 7000, 'ARS', 'c-inc'),
        tx('4', '2026-12-01', 300, 'USD', 'c-exp'),
        tx('5', '2026-12-01', 900, 'USD', 'c-inc'),
      ],
      [EXPENSE, INCOME],
    );
    expect(totals.expense).toEqual({ ARS: 1500, USD: 300 });
    expect(totals.income).toEqual({ ARS: 7000, USD: 900 });
    expect(totals.unclassified).toBe(0);
  });

  it('un mes vacío da ceros en las dos monedas', () => {
    const totals = monthTotals([], [EXPENSE, INCOME]);
    expect(totals.expense).toEqual({ ARS: 0, USD: 0 });
    expect(totals.income).toEqual({ ARS: 0, USD: 0 });
    expect(totals.unclassified).toBe(0);
  });

  it('una categoría inexistente suma a unclassified y no al total', () => {
    const totals = monthTotals([tx('1', '2026-12-01', 1000, 'ARS', 'no-existe')], [EXPENSE, INCOME]);
    expect(totals.unclassified).toBe(1);
    expect(totals.expense.ARS).toBe(0);
    expect(totals.income.ARS).toBe(0);
  });
});
