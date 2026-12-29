import { describe, expect, it } from 'vitest';
import { dayTotal, groupByDay, monthOf, monthTotals, monthView, parseLocalDate } from './index';
import type { Card, Category, Currency, Transaction, YearMonth } from './index';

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

const card: Card = { id: 'k1', name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };
const cats = [EXPENSE, INCOME];
const ym = (text: string): YearMonth => monthOf(parseLocalDate(`${text}-01`));
function buy(id: string, on: string, amountMinor: number, installments: number, currency: Currency = 'ARS'): Transaction {
  return { ...tx(id, on, amountMinor, currency, 'c-exp'), source: { kind: 'card', cardId: 'k1', installments } };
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

describe('monthView', () => {
  it('un movimiento con cuenta suma en el mes de su fecha', () => {
    const view = monthView(ym('2026-12'), [tx('1', '2026-12-05', 1000, 'ARS', 'c-exp'), tx('2', '2026-11-05', 50, 'ARS', 'c-exp')], [], cats);
    expect(view.days.map((d) => d.date)).toEqual(['2026-12-05']);
    expect(view.totals.expense.ARS).toBe(1000);
    expect(view.otherCharges).toEqual([]);
    expect(view.isEmpty).toBe(false);
    expect(view.hasUsd).toBe(false);
  });

  it('un pago con tarjeta antes y después del cierre', () => {
    const txs = [buy('antes', '2026-12-20', 1000, 1), buy('despues', '2026-12-30', 400, 1)];
    const dec = monthView(ym('2026-12'), txs, [card], cats);
    expect(dec.totals.expense.ARS).toBe(1000);
    const rows = dec.days.flatMap((d) => d.rows);
    expect(rows.find((r) => r.transaction.id === 'antes')?.thisMonth).toHaveLength(1);
    expect(rows.find((r) => r.transaction.id === 'despues')?.thisMonth).toEqual([]);
    expect(rows.find((r) => r.transaction.id === 'despues')?.charges[0]?.period).toBe('2027-01');
    const jan = monthView(ym('2027-01'), txs, [card], cats);
    expect(jan.totals.expense.ARS).toBe(400);
    expect(jan.days).toEqual([]);
    expect(jan.otherCharges.map((c) => c.transaction.id)).toEqual(['despues']);
  });

  it('las cuotas se reparten en 3 meses', () => {
    const txs = [buy('t', '2026-12-10', 10_000_000, 3)];
    const dec = monthView(ym('2026-12'), txs, [card], cats);
    expect(dec.totals.expense.ARS).toBe(3_333_334);
    expect(dec.days[0]?.rows[0]?.thisMonth.map((c) => c.number)).toEqual([1]);
    expect(dec.otherCharges).toEqual([]);
    const jan = monthView(ym('2027-01'), txs, [card], cats);
    expect(jan.totals.expense.ARS).toBe(3_333_333);
    expect(jan.otherCharges.map((c) => c.number)).toEqual([2]);
    const feb = monthView(ym('2027-02'), txs, [card], cats);
    expect(feb.totals.expense.ARS).toBe(3_333_333);
    expect(feb.otherCharges.map((c) => c.number)).toEqual([3]);
    expect(monthView(ym('2027-03'), txs, [card], cats).isEmpty).toBe(true);
  });

  it('un mes con una sola cuota en USD de una compra anterior no está vacío y tiene USD', () => {
    const view = monthView(ym('2027-01'), [buy('t', '2026-12-10', 3000, 3, 'USD')], [card], cats);
    expect(view.isEmpty).toBe(false);
    expect(view.hasUsd).toBe(true);
    expect(view.totals.expense).toEqual({ ARS: 0, USD: 1000 });
  });

  it('una tarjeta inexistente suma una sola vez, por fecha', () => {
    const view = monthView(ym('2026-12'), [buy('t', '2026-12-10', 900, 3)], [], cats);
    expect(view.totals.expense.ARS).toBe(900);
    expect(view.days[0]?.rows[0]?.charges).toEqual([]);
    expect(monthView(ym('2027-01'), [buy('t', '2026-12-10', 900, 3)], [], cats).isEmpty).toBe(true);
  });

  it('una categoría inexistente va a unclassified y las monedas no se mezclan', () => {
    const view = monthView(
      ym('2026-12'),
      [tx('1', '2026-12-01', 10, 'ARS', 'nope'), tx('2', '2026-12-01', 20, 'USD', 'c-exp'), tx('3', '2026-12-02', 30, 'ARS', 'c-exp')],
      [],
      cats,
    );
    expect(view.totals.unclassified).toBe(1);
    expect(view.totals.expense).toEqual({ ARS: 30, USD: 20 });
    expect(view.hasUsd).toBe(true);
  });
});

describe('dayTotal', () => {
  function dayRows(txs: readonly Transaction[], date: string, cards: readonly Card[] = [card]) {
    const view = monthView(ym(date.slice(0, 7)), txs, cards, cats);
    return view.days.find((day) => day.date === date)?.rows ?? [];
  }

  it('con cuenta suma los gastos del día y no los ingresos', () => {
    const rows = dayRows(
      [
        tx('1', '2026-12-05', 1000, 'ARS', 'c-exp'),
        tx('2', '2026-12-05', 500, 'ARS', 'c-exp'),
        tx('3', '2026-12-05', 7000, 'ARS', 'c-inc'),
      ],
      '2026-12-05',
    );
    expect(dayTotal(rows, cats)).toEqual({ ARS: 1500, USD: 0 });
  });

  it('una compra con tarjeta que cae en otro resumen no suma ese día', () => {
    const rows = dayRows([buy('t', '2026-12-30', 400, 1)], '2026-12-30');
    expect(rows).toHaveLength(1);
    expect(dayTotal(rows, cats)).toEqual({ ARS: 0, USD: 0 });
  });

  it('en cuotas suma solo la del mes, no el total', () => {
    const rows = dayRows([buy('t', '2026-12-10', 10_000_000, 3)], '2026-12-10');
    expect(dayTotal(rows, cats)).toEqual({ ARS: 3_333_334, USD: 0 });
  });

  it('separa pesos y dólares', () => {
    const rows = dayRows(
      [tx('1', '2026-12-05', 1000, 'ARS', 'c-exp'), tx('2', '2026-12-05', 20, 'USD', 'c-exp')],
      '2026-12-05',
    );
    expect(dayTotal(rows, cats)).toEqual({ ARS: 1000, USD: 20 });
  });

  it('una tarjeta inexistente suma entera y una categoría inexistente no suma', () => {
    const rows = dayRows(
      [buy('t', '2026-12-10', 900, 3), tx('x', '2026-12-10', 50, 'ARS', 'nope')],
      '2026-12-10',
      [],
    );
    expect(rows).toHaveLength(2);
    expect(dayTotal(rows, cats)).toEqual({ ARS: 900, USD: 0 });
  });

  it('los días más los cargos de otros meses dan el total del mes', () => {
    const view = monthView(
      ym('2026-12'),
      [
        tx('cuenta', '2026-12-01', 1000, 'ARS', 'c-exp'),
        buy('antes', '2026-12-20', 2000, 1),
        buy('despues', '2026-12-30', 400, 1),
        buy('cuotas', '2026-11-10', 3000, 3),
        tx('usd', '2026-12-20', 30, 'USD', 'c-exp'),
        buy('usd-viejo', '2026-11-05', 900, 3, 'USD'),
        tx('sueldo', '2026-12-01', 9999, 'ARS', 'c-inc'),
      ],
      [card],
      cats,
    );
    expect(view.otherCharges.length).toBeGreaterThan(0);
    const sum = { ARS: 0, USD: 0 };
    for (const day of view.days) {
      const total = dayTotal(day.rows, cats);
      sum.ARS += total.ARS;
      sum.USD += total.USD;
    }
    for (const charge of view.otherCharges) {
      if (charge.transaction.categoryId === EXPENSE.id) sum[charge.transaction.currency] += charge.amountMinor;
    }
    expect(sum).toEqual(view.totals.expense);
  });

  it('lanza RangeError si desborda', () => {
    // Sin categorías, monthView no suma nada: así el que desborda es dayTotal.
    const view = monthView(
      ym('2026-12'),
      [
        tx('1', '2026-12-05', Number.MAX_SAFE_INTEGER, 'ARS', 'c-exp'),
        tx('2', '2026-12-05', Number.MAX_SAFE_INTEGER, 'ARS', 'c-exp'),
      ],
      [],
      [],
    );
    const rows = view.days[0]?.rows ?? [];
    expect(rows).toHaveLength(2);
    expect(() => dayTotal(rows, cats)).toThrow(RangeError);
  });

  it('sin filas da ceros', () => {
    expect(dayTotal([], cats)).toEqual({ ARS: 0, USD: 0 });
  });
});
