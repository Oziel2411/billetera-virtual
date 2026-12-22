import type { Card, StatementMinimum } from './card';
import { chargesOf } from './charges';
import { dateIn, monthOf, shiftMonth } from './dates';
import type { LocalDate, YearMonth } from './dates';
import { totalsByCurrency } from './money';
import type { Currency, Money } from './money';
import type { CardPayment } from './payment';
import type { Transaction } from './transaction';

/**
 * Regla del día de cierre: una compra hecha el día del cierre entra en el resumen que cierra ese día.
 * A confirmar con un resumen real (decisión 3 de `docs/PLAN-F4.md`). Si resulta que pasa al siguiente,
 * el cambio es `date < closing`.
 */
export function inStatement(date: LocalDate, closing: LocalDate): boolean {
  return date <= closing;
}

/** Cierre del resumen `period`: la corrección si existe; si no, el día aproximado ajustado al mes. `null` fuera de 2000–2100. */
export function closingOf(card: Card, period: YearMonth): LocalDate | null {
  const override = card.overrides.find((item) => item.period === period);
  if (override !== undefined) return override.closing;
  return dateIn(period, card.closingDay);
}

/** Vencimiento del resumen `period`: la corrección si existe; si no, la primera fecha posterior al cierre con el día de vencimiento. */
export function dueOf(card: Card, period: YearMonth): LocalDate | null {
  const override = card.overrides.find((item) => item.period === period);
  if (override !== undefined) return override.due;
  const closing = closingOf(card, period);
  if (closing === null) return null;
  const sameMonth = dateIn(monthOf(closing), card.dueDay);
  if (sameMonth !== null && sameMonth > closing) return sameMonth;
  const next = shiftMonth(monthOf(closing), 1);
  return next === null ? null : dateIn(next, card.dueDay);
}

/**
 * Resumen en el que cae una compra: el primero de los períodos M-1, M y M+1 cuyo cierre no es anterior a la fecha.
 * `null` si ninguno (por ejemplo, después del último cierre de 2100). Nunca lanza, ni con correcciones no crecientes.
 */
export function statementFor(card: Card, date: LocalDate): YearMonth | null {
  const month = monthOf(date);
  for (const delta of [-1, 0, 1]) {
    const period = shiftMonth(month, delta);
    if (period === null) continue;
    const closing = closingOf(card, period);
    if (closing !== null && inStatement(date, closing)) return period;
  }
  return null;
}

export interface StatementBalance {
  /** Cargos del resumen (con cuotas). */
  readonly debt: Record<Currency, number>;
  /** Suma de `appliedMinor` por `debtCurrency`. */
  readonly paid: Record<Currency, number>;
  /** `debt − paid`: negativo = saldo a favor. */
  readonly balance: Record<Currency, number>;
}

/** Un resumen con algún pago queda fijo: no se corrigen sus fechas. */
export function isStatementLocked(payments: readonly CardPayment[], cardId: string, period: YearMonth): boolean {
  return payments.some((payment) => payment.cardId === cardId && payment.statement === period);
}

/** Deuda, pagado y saldo de un resumen, por moneda. Puede lanzar RangeError si desborda. */
export function statementBalance(
  card: Card,
  transactions: readonly Transaction[],
  payments: readonly CardPayment[],
  period: YearMonth,
): StatementBalance {
  const debt = statementTotals(card, transactions, period);
  const items: Money[] = [];
  for (const payment of payments) {
    if (payment.cardId !== card.id || payment.statement !== period) continue;
    items.push({ amountMinor: payment.appliedMinor, currency: payment.debtCurrency });
  }
  const paid = totalsByCurrency(items);
  const balance: Record<Currency, number> = { ARS: debt.ARS - paid.ARS, USD: debt.USD - paid.USD };
  if (!Number.isSafeInteger(balance.ARS) || !Number.isSafeInteger(balance.USD)) {
    throw new RangeError('El saldo se sale de los enteros seguros.');
  }
  return { debt, paid, balance };
}

/** Lo que falta para cubrir el pago mínimo de un resumen. */
export interface PendingMinimum extends StatementMinimum {
  /** Se muestra lo que falta y no el mínimo original, porque ya hay un pago en esa moneda. */
  readonly partial: boolean;
}

/**
 * El mínimo que todavía hay que pagar, por moneda. Sin pagos es el del resumen; con pagos, lo que falta,
 * sin pasar del saldo. `null` si no se conoce o si ya está cubierto en las dos monedas.
 */
export function pendingMinimum(
  minimum: StatementMinimum | undefined,
  debt: Record<Currency, number>,
  balance: Record<Currency, number>,
): PendingMinimum | null {
  const pending = (original: number | undefined, currency: Currency): number => {
    if (original === undefined) return 0;
    const paid = debt[currency] - balance[currency];
    return paid === 0 ? original : Math.max(Math.min(original - paid, balance[currency]), 0);
  };
  const ars = pending(minimum?.minimumPaymentMinor, 'ARS');
  const usd = pending(minimum?.minimumPaymentUsdMinor, 'USD');
  if (ars === 0 && usd === 0) return null;
  return {
    ...(ars > 0 && { minimumPaymentMinor: ars }),
    ...(usd > 0 && { minimumPaymentUsdMinor: usd }),
    partial:
      (ars > 0 && ars !== minimum?.minimumPaymentMinor) || (usd > 0 && usd !== minimum?.minimumPaymentUsdMinor),
  };
}

/** Totales por moneda de los cargos (un pago o cuotas) de la tarjeta que caen en `period`. Puede lanzar RangeError si desborda. */
export function statementTotals(
  card: Card,
  transactions: readonly Transaction[],
  period: YearMonth,
): Record<Currency, number> {
  const items: Money[] = [];
  for (const tx of transactions) {
    if (tx.source.kind !== 'card' || tx.source.cardId !== card.id) continue;
    for (const charge of chargesOf(card, tx)) {
      if (charge.period === period) items.push({ amountMinor: charge.amountMinor, currency: tx.currency });
    }
  }
  return totalsByCurrency(items);
}
