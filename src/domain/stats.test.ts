import { describe, expect, it } from 'vitest';
import {
  MAX_AMOUNT_MINOR,
  committedAfter,
  committedCurrencies,
  compareMonths,
  monthSummary,
  monthTotals,
  pendingAfter,
  shiftMonth,
  transactionsOfMonth,
} from './index';
import type { CurrencySummary, MonthSummary, YearMonth } from './index';
import { CARDS, CATEGORIES, DATASET, RESTO, SUPER, VISA, tx, ym } from './stats.fixture';

const OCT = ym('2026-10');
const NOV = ym('2026-11');
const DEC = ym('2026-12');
const JAN = ym('2027-01');

function months(from: YearMonth, count: number): YearMonth[] {
  const result: YearMonth[] = [];
  for (let index = 0; index < count; index += 1) {
    const month = shiftMonth(from, index);
    if (month !== null) result.push(month);
  }
  return result;
}

describe('monthSummary en consumo', () => {
  it('los totales son los de monthTotals(transactionsOfMonth(...))', () => {
    for (const month of months(ym('2026-09'), 15)) {
      const summary = monthSummary(month, DATASET, CARDS, CATEGORIES, 'consumption');
      const totals = monthTotals(transactionsOfMonth(DATASET, month), CATEGORIES);
      for (const currency of ['ARS', 'USD'] as const) {
        expect(summary.byCurrency[currency].income).toBe(totals.income[currency]);
        expect(summary.byCurrency[currency].expense).toBe(totals.expense[currency]);
        const byCategory = summary.byCurrency[currency].byCategory.reduce((sum, item) => sum + item.amountMinor, 0);
        const bySource = summary.byCurrency[currency].bySource.reduce((sum, item) => sum + item.amountMinor, 0);
        expect(byCategory).toBe(totals.expense[currency]);
        expect(bySource).toBe(totals.expense[currency]);
      }
      expect(summary.unclassified).toBe(totals.unclassified);
    }
  });

  it('los valores calculados a mano', () => {
    const expected: [YearMonth, number, number][] = [
      [OCT, 59001, 0],
      [NOV, 172000, 0],
      [DEC, 35700, 60000],
    ];
    for (const [month, ars, usd] of expected) {
      const summary = monthSummary(month, DATASET, CARDS, CATEGORIES, 'consumption');
      expect(summary.byCurrency.ARS.expense).toBe(ars);
      expect(summary.byCurrency.USD.expense).toBe(usd);
    }
    const flow: [YearMonth, number, number][] = [
      [OCT, 53001, 0],
      [NOV, 53000, 0],
      [DEC, 55700, 10000],
      [JAN, 15000, 10000],
    ];
    for (const [month, ars, usd] of flow) {
      const summary = monthSummary(month, DATASET, CARDS, CATEGORIES);
      expect(summary.byCurrency.ARS.expense).toBe(ars);
      expect(summary.byCurrency.USD.expense).toBe(usd);
    }
  });

  it('una compra en cuotas suma entera en el mes de la compra', () => {
    const nov = monthSummary(NOV, DATASET, CARDS, CATEGORIES, 'consumption');
    expect(nov.byCurrency.ARS.byCategory.map((item) => [item.categoryId, item.amountMinor])).toEqual([
      [RESTO.id, 120000],
      [SUPER.id, 52000],
    ]);
    expect(nov.byCurrency.ARS.bySource.map((item) => [item.key, item.amountMinor])).toEqual([
      ['card:k-visa', 132000],
      ['account:a-efectivo', 40000],
    ]);
  });

  it('un mes con solo cuotas anteriores está vacío en consumo y no en flujo', () => {
    const consumption = monthSummary(JAN, DATASET, CARDS, CATEGORIES, 'consumption');
    expect(consumption.isEmpty).toBe(true);
    expect(consumption.hasUsd).toBe(false);
    const flow = monthSummary(JAN, DATASET, CARDS, CATEGORIES, 'flow');
    expect(flow.isEmpty).toBe(false);
    expect(flow.hasUsd).toBe(true);
  });

  it('la tarjeta inexistente y la categoría inexistente, igual que en flujo', () => {
    const consumption = monthSummary(DEC, DATASET, CARDS, CATEGORIES, 'consumption');
    expect(consumption.unclassified).toBe(1);
    expect(consumption.byCurrency.ARS.bySource.find((item) => item.key === 'card:k-no-existe')?.amountMinor).toBe(700);
  });

  it('conservación: sumando todos los meses, consumo y flujo gastan lo mismo', () => {
    const totals = { flow: { ARS: 0, USD: 0 }, consumption: { ARS: 0, USD: 0 } };
    for (const month of months(ym('2026-09'), 16)) {
      for (const view of ['flow', 'consumption'] as const) {
        const summary = monthSummary(month, DATASET, CARDS, CATEGORIES, view);
        totals[view].ARS += summary.byCurrency.ARS.expense;
        totals[view].USD += summary.byCurrency.USD.expense;
      }
    }
    expect(totals.flow).toEqual({ ARS: 266701, USD: 60000 });
    expect(totals.consumption).toEqual(totals.flow);
  });
});

describe('compareMonths', () => {
  const dec = monthSummary(DEC, DATASET, CARDS, CATEGORIES);
  const nov = monthSummary(NOV, DATASET, CARDS, CATEGORIES);

  it('ingresos, gastos, ahorro y tasa en puntos', () => {
    const comparison = compareMonths(dec, nov, NOV);
    expect(comparison?.previousMonth).toBe(NOV);
    expect(comparison?.previousEmpty).toBe(false);
    const ars = comparison?.byCurrency.ARS;
    expect(ars?.income).toEqual({ previous: 200000, delta: 50000, percent: 25 });
    expect(ars?.expense.previous).toBe(53000);
    expect(ars?.expense.delta).toBe(2700);
    expect(ars?.expense.percent).toBeCloseTo((2700 / 53000) * 100, 5);
    expect(ars?.savings).toEqual({ previous: 147000, delta: 47300, percent: (47300 / 147000) * 100 });
    expect(ars?.savingsRatePoints).toBeCloseTo(77.72 - 73.5, 5);
  });

  it('por categoría, en el orden de este mes', () => {
    const ars = compareMonths(dec, nov, NOV)?.byCurrency.ARS;
    expect(ars?.byCategory).toEqual([
      { categoryId: SUPER.id, current: 42700, previous: 40000, delta: 2700, percent: (2700 / 40000) * 100 },
      { categoryId: RESTO.id, current: 13000, previous: 13000, delta: 0, percent: 0 },
    ]);
  });

  it('las categorías que bajaron a 0 van al final, y las nuevas tienen porcentaje null', () => {
    const decC = monthSummary(DEC, DATASET, CARDS, CATEGORIES, 'consumption');
    const novC = monthSummary(NOV, DATASET, CARDS, CATEGORIES, 'consumption');
    const comparison = compareMonths(decC, novC, NOV);
    expect(comparison?.byCurrency.ARS.byCategory).toEqual([
      { categoryId: SUPER.id, current: 35700, previous: 52000, delta: -16300, percent: (-16300 / 52000) * 100 },
      { categoryId: RESTO.id, current: 0, previous: 120000, delta: -120000, percent: -100 },
    ]);
    expect(comparison?.byCurrency.USD.byCategory).toEqual([
      { categoryId: SUPER.id, current: 60000, previous: 0, delta: 60000, percent: null },
    ]);
    expect(comparison?.byCurrency.USD.savingsRatePoints).toBeNull();
  });

  it('con un ahorro anterior negativo, el porcentaje conserva el signo de la diferencia', () => {
    const oct = monthSummary(OCT, DATASET, CARDS, CATEGORIES);
    const before = monthSummary(ym('2026-09'), [tx('x', '2026-09-01', 1000, SUPER.id)], CARDS, CATEGORIES);
    const savings = compareMonths(oct, before, ym('2026-09'))?.byCurrency.ARS.savings;
    expect(savings?.previous).toBe(-1000);
    expect(savings?.delta).toBeGreaterThan(0);
    expect(savings?.percent).toBeGreaterThan(0);
  });

  it('el mes anterior vacío, y sin mes anterior', () => {
    const empty = monthSummary(ym('2026-09'), DATASET, CARDS, CATEGORIES);
    expect(compareMonths(monthSummary(OCT, DATASET, CARDS, CATEGORIES), empty, ym('2026-09'))?.previousEmpty).toBe(true);
    expect(compareMonths(dec, null, null)).toBeNull();
  });

  it('una diferencia que desborda lanza RangeError', () => {
    const side = (savings: number): CurrencySummary => ({
      income: 0,
      expense: 0,
      savings,
      savingsRate: null,
      byCategory: [],
      bySource: [],
    });
    const summary = (savings: number): MonthSummary => ({
      byCurrency: { ARS: side(savings), USD: side(0) },
      hasUsd: false,
      isEmpty: false,
      unclassified: 0,
    });
    expect(() => compareMonths(summary(Number.MAX_SAFE_INTEGER), summary(-Number.MAX_SAFE_INTEGER), NOV)).toThrow(
      RangeError,
    );
  });
});

describe('committedAfter', () => {
  it('por mes ascendente y por moneda, con cuotas y compras en un pago', () => {
    const committed = committedAfter(CARDS, DATASET, DEC);
    expect(committed.months.map((month) => month.period)).toEqual(months(JAN, 10));
    expect(committed.months[0]).toEqual({
      period: JAN,
      byCurrency: { ARS: 15000, USD: 10000 },
      installments: 2,
      singles: 1,
    });
    expect(committed.months[5]).toEqual({
      period: ym('2027-06'),
      byCurrency: { ARS: 10000, USD: 0 },
      installments: 1,
      singles: 0,
    });
    expect(committed.total).toEqual({ ARS: 105000, USD: 50000 });
    expect(committed.hasUsd).toBe(true);
    expect(committedCurrencies(committed)).toEqual(['ARS', 'USD']);
  });

  it('por tarjeta, la suma es igual a pendingAfter', () => {
    for (const after of [OCT, NOV, DEC, JAN]) {
      const committed = committedAfter(CARDS, DATASET, after);
      expect(committed.total).toEqual(pendingAfter(VISA, DATASET, after));
    }
  });

  it('cada mes es la parte de tarjetas del Resumen en flujo de ese mes', () => {
    const committed = committedAfter(CARDS, DATASET, OCT);
    for (const month of committed.months) {
      const summary = monthSummary(month.period, DATASET, CARDS, CATEGORIES);
      for (const currency of ['ARS', 'USD'] as const) {
        const card = summary.byCurrency[currency].bySource.find((item) => item.key === 'card:k-visa');
        expect(month.byCurrency[currency]).toBe(card?.amountMinor ?? 0);
      }
    }
  });

  it('salta la tarjeta inexistente y los cargos sin período', () => {
    const late = tx('late', '2100-12-20', 300, SUPER.id, { kind: 'card', cardId: VISA.id, installments: 3 });
    const ghost = tx('ghost', '2026-12-20', 3000, SUPER.id, { kind: 'card', cardId: 'k-no-existe', installments: 3 });
    const committed = committedAfter(CARDS, [late, ghost], ym('2100-11'));
    expect(committed.months).toEqual([
      { period: ym('2100-12'), byCurrency: { ARS: 100, USD: 0 }, installments: 1, singles: 0 },
    ]);
    expect(committedAfter(CARDS, [ghost], DEC).months).toEqual([]);
  });

  it('sin nada por venir: vacío y solo pesos', () => {
    const committed = committedAfter(CARDS, DATASET, ym('2027-10'));
    expect(committed.months).toEqual([]);
    expect(committed.total).toEqual({ ARS: 0, USD: 0 });
    expect(committedCurrencies(committed)).toEqual(['ARS']);
  });

  it('un desborde lanza RangeError', () => {
    const many = Array.from({ length: 1000 }, (_, index) =>
      tx(String(index), '2026-12-10', MAX_AMOUNT_MINOR, SUPER.id, { kind: 'card', cardId: VISA.id, installments: 1 }),
    );
    expect(() => committedAfter(CARDS, many, NOV)).toThrow(RangeError);
  });
});
