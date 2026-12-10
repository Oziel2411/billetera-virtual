import { describe, expect, it } from 'vitest';
import {
  MAX_AMOUNT_MINOR,
  chargesInPeriod,
  chargesOf,
  closingOf,
  installmentAmounts,
  monthOf,
  parseLocalDate,
  pendingAfter,
  setStatementDates,
  statementTotals,
} from './index';
import type { Card, Currency, Transaction, YearMonth } from './index';

const date = parseLocalDate;
const ym = (text: string): YearMonth => monthOf(date(`${text}-01`));
const card: Card = { id: 'k1', name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };

function buy(
  id: string,
  on: string,
  amountMinor: number,
  installments: number,
  currency: Currency = 'ARS',
  cardId = 'k1',
): Transaction {
  return { id, date: date(on), amountMinor, currency, categoryId: 'c', note: '', source: { kind: 'card', cardId, installments } };
}

describe('installmentAmounts', () => {
  it('la primera cuota se lleva el resto', () => {
    expect(installmentAmounts(10_000_000, 3)).toEqual([3_333_334, 3_333_333, 3_333_333]);
  });

  it('1 cuota da el total y un monto divisible da cuotas iguales', () => {
    expect(installmentAmounts(12_345, 1)).toEqual([12_345]);
    expect(installmentAmounts(9_000_000, 3)).toEqual([3_000_000, 3_000_000, 3_000_000]);
  });

  it('la suma siempre da el total y todo es entero', () => {
    for (const total of [1, 2, 71, 72, 73, 99_999, 10_000_001, MAX_AMOUNT_MINOR]) {
      for (const count of [1, 2, 3, 6, 12, 71, 72]) {
        if (total < count) continue;
        const amounts = installmentAmounts(total, count);
        expect(amounts).toHaveLength(count);
        expect(amounts.every((a) => Number.isSafeInteger(a) && a >= 1)).toBe(true);
        expect(amounts.reduce((sum, a) => sum + a, 0)).toBe(total);
      }
    }
  });

  it('con MAX_AMOUNT_MINOR en 72 cuotas no hay pérdida', () => {
    const amounts = installmentAmounts(MAX_AMOUNT_MINOR, 72);
    expect(amounts.reduce((sum, a) => sum + a, 0)).toBe(MAX_AMOUNT_MINOR);
  });
});

describe('chargesOf', () => {
  it('3 cuotas caen en resúmenes consecutivos desde el de la compra', () => {
    const charges = chargesOf(card, buy('t', '2026-12-10', 10_000_000, 3));
    expect(charges.map((c) => c.period)).toEqual(['2026-12', '2027-01', '2027-02']);
    expect(charges.map((c) => c.number)).toEqual([1, 2, 3]);
    expect(charges.every((c) => c.count === 3)).toBe(true);
    expect(charges.map((c) => c.amountMinor)).toEqual([3_333_334, 3_333_333, 3_333_333]);
  });

  it('una compra posterior al cierre arranca en el resumen siguiente', () => {
    const charges = chargesOf(card, buy('t', '2026-12-30', 900, 3));
    expect(charges.map((c) => c.period)).toEqual(['2027-01', '2027-02', '2027-03']);
    expect(chargesOf(card, buy('u', '2026-12-30', 900, 1)).map((c) => c.period)).toEqual(['2027-01']);
  });

  it('corregir un cierre mueve todas las cuotas', () => {
    const tx = buy('t', '2026-12-29', 900, 3);
    expect(chargesOf(card, tx).map((c) => c.period)).toEqual(['2027-01', '2027-02', '2027-03']);
    const corrected = setStatementDates(card, ym('2026-12'), '2026-12-30', '2027-01-08', []);
    expect(closingOf(corrected, ym('2026-12'))).toBe('2026-12-30');
    expect(chargesOf(corrected, tx).map((c) => c.period)).toEqual(['2026-12', '2027-01', '2027-02']);
  });

  it('las cuotas que pasan de 2100-12 quedan con period null y no lanza', () => {
    const charges = chargesOf(card, buy('t', '2100-11-10', 900, 4));
    expect(charges.map((c) => c.period)).toEqual(['2100-11', '2100-12', null, null]);
    expect(chargesOf(card, buy('u', '2100-12-30', 900, 2)).map((c) => c.period)).toEqual([null, null]);
  });

  it('una compra con cuenta no tiene cargos', () => {
    const tx: Transaction = { ...buy('t', '2026-12-10', 900, 1), source: { kind: 'account', accountId: 'a' } };
    expect(chargesOf(card, tx)).toEqual([]);
  });
});

describe('statementTotals y pendingAfter con cuotas', () => {
  const txs = [
    buy('a', '2026-12-10', 10_000_000, 3),
    buy('b', '2026-12-11', 500, 1),
    buy('c', '2026-11-30', 6_000, 2, 'USD'),
    buy('d', '2026-12-12', 900, 1, 'ARS', 'otra'),
  ];

  it('suma los cargos del período por moneda', () => {
    expect(statementTotals(card, txs, ym('2026-12'))).toEqual({ ARS: 3_333_334 + 500, USD: 3_000 });
    expect(statementTotals(card, txs, ym('2027-01'))).toEqual({ ARS: 3_333_333, USD: 3_000 });
    expect(statementTotals(card, txs, ym('2027-02'))).toEqual({ ARS: 3_333_333, USD: 0 });
  });

  it('pendingAfter suma lo posterior al período', () => {
    expect(pendingAfter(card, txs, ym('2026-12'))).toEqual({ ARS: 6_666_666, USD: 3_000 });
    expect(pendingAfter(card, txs, ym('2027-02'))).toEqual({ ARS: 0, USD: 0 });
  });

  it('chargesInPeriod ignora tarjetas inexistentes', () => {
    const charges = chargesInPeriod([card], txs, ym('2026-12'));
    expect(charges.map((c) => c.transaction.id).sort()).toEqual(['a', 'b', 'c']);
  });
});
