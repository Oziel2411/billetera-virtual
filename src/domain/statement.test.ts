import { describe, expect, it } from 'vitest';
import {
  closingOf,
  dueOf,
  inStatement,
  monthOf,
  parseLocalDate,
  setStatementDates,
  statementFor,
  statementTotals,
} from './index';
import type { Card, Currency, Transaction, YearMonth } from './index';

function ym(text: string): YearMonth {
  return monthOf(parseLocalDate(`${text}-01`));
}
const date = parseLocalDate;

function mkCard(closingDay: number, dueDay: number): Card {
  return { id: 'k1', name: 'Visa', closingDay, dueDay, archived: false, overrides: [] };
}

function purchase(id: string, on: string, amountMinor: number, currency: Currency, cardId = 'k1'): Transaction {
  return { id, date: date(on), amountMinor, currency, categoryId: 'c', note: '', source: { kind: 'card', cardId, installments: 1 } };
}

describe('closingOf / dueOf', () => {
  it('el día 31 se ajusta en los meses cortos', () => {
    const card = mkCard(31, 10);
    expect(closingOf(card, ym('2026-02'))).toBe('2026-02-28');
    expect(closingOf(card, ym('2028-02'))).toBe('2028-02-29');
    expect(closingOf(card, ym('2026-04'))).toBe('2026-04-30');
    expect(closingOf(card, ym('2026-12'))).toBe('2026-12-31');
  });

  it('el vencimiento es la primera fecha posterior al cierre con ese día', () => {
    expect(dueOf(mkCard(28, 8), ym('2026-12'))).toBe('2027-01-08');
    expect(dueOf(mkCard(5, 15), ym('2026-12'))).toBe('2026-12-15');
    expect(dueOf(mkCard(5, 5), ym('2026-12'))).toBe('2027-01-05');
    expect(dueOf(mkCard(10, 31), ym('2026-02'))).toBe('2026-02-28');
  });

  it('el vencimiento fuera de 2000-2100 es null, sin lanzar', () => {
    expect(dueOf(mkCard(28, 8), ym('2100-12'))).toBeNull();
  });

  it('una corrección reemplaza a las dos fechas', () => {
    const card = setStatementDates(mkCard(28, 8), ym('2026-12'), '2026-12-26', '2027-01-06');
    expect(closingOf(card, ym('2026-12'))).toBe('2026-12-26');
    expect(dueOf(card, ym('2026-12'))).toBe('2027-01-06');
    expect(closingOf(card, ym('2026-11'))).toBe('2026-11-28');
  });
});

describe('statementFor', () => {
  const card = mkCard(10, 20);

  it('la compra del día del cierre va al período P y la del día siguiente a P+1', () => {
    expect(inStatement(date('2026-12-10'), date('2026-12-10'))).toBe(true);
    expect(inStatement(date('2026-12-11'), date('2026-12-10'))).toBe(false);
    expect(statementFor(card, date('2026-12-10'))).toBe('2026-12');
    expect(statementFor(card, date('2026-12-11'))).toBe('2027-01');
    expect(statementFor(card, date('2026-12-01'))).toBe('2026-12');
    expect(statementFor(card, date('2026-12-31'))).toBe('2027-01');
  });

  it('una corrección dentro de P mueve la frontera', () => {
    const fixed = setStatementDates(card, ym('2026-12'), '2026-12-14', '2026-12-28');
    expect(statementFor(fixed, date('2026-12-14'))).toBe('2026-12');
    expect(statementFor(fixed, date('2026-12-15'))).toBe('2027-01');
  });

  it('una corrección el 2 del mes siguiente: la compra del 1/1 va a diciembre y la del 3/1 a enero', () => {
    const fixed = setStatementDates(mkCard(28, 8), ym('2026-12'), '2027-01-02', '2027-01-12');
    expect(statementFor(fixed, date('2027-01-01'))).toBe('2026-12');
    expect(statementFor(fixed, date('2027-01-02'))).toBe('2026-12');
    expect(statementFor(fixed, date('2027-01-03'))).toBe('2027-01');
  });

  it('después del último cierre de 2100 da null, sin lanzar', () => {
    expect(statementFor(mkCard(10, 20), date('2100-12-11'))).toBeNull();
    expect(statementFor(mkCard(10, 20), date('2100-12-10'))).toBe('2100-12');
  });

  it('en 2000-01 saltea el mes anterior inexistente', () => {
    expect(statementFor(card, date('2000-01-05'))).toBe('2000-01');
    expect(statementFor(card, date('2000-01-20'))).toBe('2000-02');
  });

  it('con correcciones no crecientes (datos viejos) no lanza', () => {
    const odd: Card = {
      ...card,
      overrides: [
        { period: ym('2026-11'), closing: date('2026-12-09'), due: date('2026-12-20') },
        { period: ym('2026-12'), closing: date('2026-12-02'), due: date('2026-12-12') },
      ],
    };
    expect(() => statementFor(odd, date('2026-12-05'))).not.toThrow();
    expect(statementFor(odd, date('2026-12-05'))).toBe('2026-11');
  });
});

describe('statementTotals', () => {
  it('suma por moneda solo las compras de esa tarjeta en ese período', () => {
    const card = mkCard(10, 20);
    const txs = [
      purchase('1', '2026-12-05', 1000, 'ARS'),
      purchase('2', '2026-12-10', 500, 'ARS'),
      purchase('3', '2026-12-08', 250, 'USD'),
      purchase('4', '2026-12-11', 9999, 'ARS'),
      purchase('5', '2026-12-05', 7777, 'ARS', 'otra'),
      { ...purchase('6', '2026-12-05', 1, 'ARS'), source: { kind: 'account', accountId: 'k1' } } as Transaction,
    ];
    expect(statementTotals(card, txs, ym('2026-12'))).toStrictEqual({ ARS: 1500, USD: 250 });
    expect(statementTotals(card, txs, ym('2027-01'))).toStrictEqual({ ARS: 9999, USD: 0 });
  });
});
