import type { Card } from './card';
import { shiftMonth } from './dates';
import type { YearMonth } from './dates';
import { totalsByCurrency } from './money';
import type { Currency, Money } from './money';
import { statementFor } from './statement';
import type { Transaction } from './transaction';

/**
 * Reparto de un total en cuotas, en centavos: la primera cuota se lleva el resto.
 * Solo enteros; la suma siempre da el total. Con `count` o `total` inválidos lanza RangeError.
 */
export function installmentAmounts(totalMinor: number, count: number): number[] {
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 0 || !Number.isSafeInteger(count) || count < 1) {
    throw new RangeError('Total o cantidad de cuotas inválidos.');
  }
  const base = Math.floor(totalMinor / count);
  const rest = totalMinor - base * count;
  const amounts: number[] = [];
  for (let index = 0; index < count; index += 1) amounts.push(index === 0 ? base + rest : base);
  return amounts;
}

export interface Charge {
  readonly transaction: Transaction;
  /** 1..count */
  readonly number: number;
  readonly count: number;
  readonly amountMinor: number;
  /** `null` = sin resumen (después de 2100-12). */
  readonly period: YearMonth | null;
}

/**
 * Cargos de una compra con tarjeta: la cuota `k` (desde 0) cae en `shiftMonth(statementFor(card, fecha), k)`.
 * Vacío si la compra no es con tarjeta. Nunca lanza.
 */
export function chargesOf(card: Card, tx: Transaction): Charge[] {
  if (tx.source.kind !== 'card') return [];
  const count = tx.source.installments;
  let amounts: number[];
  try {
    amounts = installmentAmounts(tx.amountMinor, count);
  } catch {
    amounts = [tx.amountMinor];
  }
  const first = statementFor(card, tx.date);
  return amounts.map((amountMinor, index) => ({
    transaction: tx,
    number: index + 1,
    count: amounts.length,
    amountMinor,
    period: first === null ? null : shiftMonth(first, index),
  }));
}

/** Todos los cargos, de las tarjetas que existen, cuyo período es `period`. */
export function chargesInPeriod(
  cards: readonly Card[],
  transactions: readonly Transaction[],
  period: YearMonth,
): Charge[] {
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const result: Charge[] = [];
  for (const tx of transactions) {
    if (tx.source.kind !== 'card') continue;
    const card = cardById.get(tx.source.cardId);
    if (card === undefined) continue;
    for (const charge of chargesOf(card, tx)) {
      if (charge.period === period) result.push(charge);
    }
  }
  return result;
}

/** Suma por moneda de los cargos de la tarjeta con período posterior a `period`. Puede lanzar RangeError si desborda. */
export function pendingAfter(
  card: Card,
  transactions: readonly Transaction[],
  period: YearMonth,
): Record<Currency, number> {
  const items: Money[] = [];
  for (const tx of transactions) {
    if (tx.source.kind !== 'card' || tx.source.cardId !== card.id) continue;
    for (const charge of chargesOf(card, tx)) {
      if (charge.period !== null && charge.period > period) {
        items.push({ amountMinor: charge.amountMinor, currency: tx.currency });
      }
    }
  }
  return totalsByCurrency(items);
}
