import { describe, expect, it } from 'vitest';
import { MAX_AMOUNT_MINOR, monthOf, monthSummary, monthView, parseLocalDate, percentOf, summaryCurrencies } from './index';
import type { Card, Category, Currency, Transaction, TransactionSource } from './index';

const SUPER: Category = { id: 'c-super', name: 'Súper', icon: '🛒', kind: 'expense', archived: false };
const RESTO: Category = { id: 'c-resto', name: 'Resto', icon: '🍽️', kind: 'expense', archived: false };
const SUELDO: Category = { id: 'c-sueldo', name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
const CATEGORIES = [SUPER, RESTO, SUELDO];
// Cierra el 28: una compra del 10/12 va al resumen de diciembre; una del 30/12, al de enero.
const VISA: Card = { id: 'k-visa', name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };
const CARDS = [VISA];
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

const MIXED: Transaction[] = [
  tx('t1', '2026-12-01', 10000, SUPER.id),
  tx('t2', '2026-12-02', 100000, SUELDO.id),
  tx('t3', '2026-12-10', 3000, RESTO.id, visa(1)), // resumen de diciembre
  tx('t4', '2026-12-30', 5000, SUPER.id, visa(1)), // resumen de enero: no suma en diciembre
  tx('t5', '2026-11-10', 9001, RESTO.id, visa(3)), // 3001 nov, 3000 dic, 3000 ene
  tx('t6', '2026-12-05', 700, SUPER.id, { kind: 'card', cardId: 'k-no-existe', installments: 1 }), // por fecha
  tx('t7', '2026-12-06', 400, 'c-no-existe'), // sin categoría válida
  tx('t8', '2026-12-11', 2000, SUPER.id, visa(1), 'USD'),
];

describe('monthSummary', () => {
  const summary = monthSummary(DEC, MIXED, CARDS, CATEGORIES);

  it('suma exactamente lo mismo que monthView', () => {
    const view = monthView(DEC, MIXED, CARDS, CATEGORIES);
    for (const currency of ['ARS', 'USD'] as const) {
      expect(summary.byCurrency[currency].income).toBe(view.totals.income[currency]);
      expect(summary.byCurrency[currency].expense).toBe(view.totals.expense[currency]);
      const byCategory = summary.byCurrency[currency].byCategory.reduce((sum, item) => sum + item.amountMinor, 0);
      const bySource = summary.byCurrency[currency].bySource.reduce((sum, item) => sum + item.amountMinor, 0);
      expect(byCategory).toBe(view.totals.expense[currency]);
      expect(bySource).toBe(view.totals.expense[currency]);
    }
    expect(summary.unclassified).toBe(view.totals.unclassified);
    expect(summary.unclassified).toBe(1);
  });

  it('ingresos, gastos y ahorro en pesos', () => {
    const ars = summary.byCurrency.ARS;
    expect(ars.income).toBe(100000);
    expect(ars.expense).toBe(16700);
    expect(ars.savings).toBe(83300);
    expect(ars.savingsRate).toBeCloseTo(83.3, 5);
  });

  it('por categoría: solo gastos, de mayor a menor, con porcentaje', () => {
    expect(summary.byCurrency.ARS.byCategory.map((item) => [item.categoryId, item.amountMinor])).toEqual([
      [SUPER.id, 10700],
      [RESTO.id, 6000],
    ]);
    expect(summary.byCurrency.ARS.byCategory[0]?.percent).toBeCloseTo((10700 / 16700) * 100, 5);
  });

  it('por medio: la cuota suma en el mes del resumen y la tarjeta inexistente por fecha', () => {
    expect(summary.byCurrency.ARS.bySource.map((item) => [item.key, item.amountMinor])).toEqual([
      ['account:a1', 10000],
      ['card:k-visa', 6000],
      ['card:k-no-existe', 700],
    ]);
    const january = monthSummary(JAN, MIXED, CARDS, CATEGORIES);
    expect(january.byCurrency.ARS.bySource).toEqual([
      { key: 'card:k-visa', amountMinor: 8000, percent: 100 },
    ]);
  });

  it('ARS y USD nunca se mezclan; sin ingresos la tasa es null y el ahorro negativo', () => {
    const usd = summary.byCurrency.USD;
    expect(usd.expense).toBe(2000);
    expect(usd.income).toBe(0);
    expect(usd.savings).toBe(-2000);
    expect(usd.savingsRate).toBeNull();
    expect(usd.byCategory).toEqual([{ categoryId: SUPER.id, amountMinor: 2000, percent: 100 }]);
    expect(summary.hasUsd).toBe(true);
    expect(summaryCurrencies(summary)).toEqual(['ARS', 'USD']);
  });

  it('desempata por id con montos iguales', () => {
    const result = monthSummary(
      DEC,
      [tx('1', '2026-12-01', 500, RESTO.id), tx('2', '2026-12-01', 500, SUPER.id)],
      CARDS,
      CATEGORIES,
    );
    expect(result.byCurrency.ARS.byCategory.map((item) => item.categoryId)).toEqual([RESTO.id, SUPER.id]);
  });

  it('un mes vacío: ceros, sin porcentajes y solo ARS', () => {
    const empty = monthSummary(DEC, [], CARDS, CATEGORIES);
    expect(empty.isEmpty).toBe(true);
    expect(empty.byCurrency.ARS).toEqual({
      income: 0,
      expense: 0,
      savings: 0,
      savingsRate: null,
      byCategory: [],
      bySource: [],
    });
    expect(summaryCurrencies(empty)).toEqual(['ARS']);
  });

  it('solo ingresos: la tasa de ahorro es 100', () => {
    const result = monthSummary(DEC, [tx('1', '2026-12-01', 500, SUELDO.id)], CARDS, CATEGORIES);
    expect(result.byCurrency.ARS.savingsRate).toBe(100);
    expect(result.byCurrency.ARS.byCategory).toEqual([]);
  });

  it('un desborde lanza RangeError', () => {
    const many = Array.from({ length: 1000 }, (_, index) => tx(String(index), '2026-12-01', MAX_AMOUNT_MINOR, SUPER.id));
    expect(() => monthSummary(DEC, many, CARDS, CATEGORIES)).toThrow(RangeError);
  });
});

describe('percentOf', () => {
  it('con total 0 da null, nunca NaN', () => {
    expect(percentOf(0, 0)).toBeNull();
    expect(percentOf(1, 4)).toBe(25);
  });

  it('con montos máximos no pierde la escala', () => {
    expect(percentOf(MAX_AMOUNT_MINOR, MAX_AMOUNT_MINOR)).toBe(100);
  });
});
