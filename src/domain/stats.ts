import type { Card } from './card';
import { chargesOf } from './charges';
import type { YearMonth } from './dates';
import { CURRENCIES } from './money';
import type { Currency } from './money';
import { percentOf } from './summary';
import type { CurrencySummary, MonthSummary } from './summary';
import type { Transaction } from './transaction';

// ── Comparación con el mes anterior (docs/PLAN-F7.md §1.2) ──

export interface Change {
  readonly previous: number;
  /** `current − previous`, en centavos. */
  readonly delta: number;
  /** `delta / |previous| × 100`, sin redondear; `null` si `previous` es 0. */
  readonly percent: number | null;
}

export interface CategoryChange extends Change {
  readonly categoryId: string;
  readonly current: number;
}

export interface CurrencyComparison {
  readonly income: Change;
  readonly expense: Change;
  readonly savings: Change;
  /** Diferencia de la tasa de ahorro en puntos; `null` si alguna de las dos tasas es `null`. */
  readonly savingsRatePoints: number | null;
  /**
   * Las categorías de gasto de los dos meses: primero las de este mes, en el orden de su lista; después las que
   * quedaron en 0, por lo que se gastó antes (de mayor a menor, empate por id).
   */
  readonly byCategory: readonly CategoryChange[];
}

export interface MonthComparison {
  readonly previousMonth: YearMonth;
  /** El mes anterior no tiene nada que sume en esta vista. */
  readonly previousEmpty: boolean;
  readonly byCurrency: Record<Currency, CurrencyComparison>;
}

function changeOf(current: number, previous: number): Change {
  const delta = current - previous;
  if (!Number.isSafeInteger(delta)) throw new RangeError('La diferencia se sale de los enteros seguros.');
  return { previous, delta, percent: percentOf(delta, Math.abs(previous)) };
}

function compareCurrency(current: CurrencySummary, previous: CurrencySummary): CurrencyComparison {
  const previousById = new Map(previous.byCategory.map((item) => [item.categoryId, item.amountMinor]));
  const byCategory: CategoryChange[] = current.byCategory.map((item) => ({
    categoryId: item.categoryId,
    current: item.amountMinor,
    ...changeOf(item.amountMinor, previousById.get(item.categoryId) ?? 0),
  }));
  const currentIds = new Set(current.byCategory.map((item) => item.categoryId));
  // `previous.byCategory` ya viene de mayor a menor con empate por id.
  for (const item of previous.byCategory) {
    if (currentIds.has(item.categoryId)) continue;
    byCategory.push({ categoryId: item.categoryId, current: 0, ...changeOf(0, item.amountMinor) });
  }
  return {
    income: changeOf(current.income, previous.income),
    expense: changeOf(current.expense, previous.expense),
    savings: changeOf(current.savings, previous.savings),
    savingsRatePoints:
      current.savingsRate === null || previous.savingsRate === null ? null : current.savingsRate - previous.savingsRate,
    byCategory,
  };
}

/**
 * Compara dos resúmenes **de la misma vista**. `null` si no hay mes anterior (enero de 2000).
 * Puede lanzar RangeError si una diferencia se sale de los enteros seguros.
 */
export function compareMonths(
  current: MonthSummary,
  previous: MonthSummary | null,
  previousMonth: YearMonth | null,
): MonthComparison | null {
  if (previous === null || previousMonth === null) return null;
  return {
    previousMonth,
    previousEmpty: previous.isEmpty,
    byCurrency: {
      ARS: compareCurrency(current.byCurrency.ARS, previous.byCurrency.ARS),
      USD: compareCurrency(current.byCurrency.USD, previous.byCurrency.USD),
    },
  };
}

// ── Deuda futura en tarjetas (docs/PLAN-F7.md §1.3) ──

export interface CommittedMonth {
  readonly period: YearMonth;
  readonly byCurrency: Record<Currency, number>;
  /** Cargos que son cuotas de compras en más de un pago. */
  readonly installments: number;
  /** Cargos de compras en un pago. */
  readonly singles: number;
}

export interface Committed {
  /** Por período ascendente; solo los meses que tienen algo. */
  readonly months: readonly CommittedMonth[];
  readonly total: Record<Currency, number>;
  readonly hasUsd: boolean;
}

interface MutableMonth {
  byCurrency: Record<Currency, number>;
  installments: number;
  singles: number;
}

function addTo(totals: Record<Currency, number>, currency: Currency, amountMinor: number): void {
  const next = totals[currency] + amountMinor;
  if (!Number.isSafeInteger(next)) throw new RangeError('El total se sale de los enteros seguros.');
  totals[currency] = next;
}

/**
 * Todos los cargos de las tarjetas que existen con período posterior a `after`, por mes y por moneda: las cuotas
 * que faltan y las compras en un pago que caen en un resumen futuro. Bruto: no descuenta pagos. Salta las tarjetas
 * inexistentes y los cargos sin período. Puede lanzar RangeError si los totales desbordan.
 */
export function committedAfter(
  cards: readonly Card[],
  transactions: readonly Transaction[],
  after: YearMonth,
): Committed {
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const byPeriod = new Map<YearMonth, MutableMonth>();
  const total: Record<Currency, number> = { ARS: 0, USD: 0 };
  let hasUsd = false;

  for (const tx of transactions) {
    if (tx.source.kind !== 'card') continue;
    const card = cardById.get(tx.source.cardId);
    if (card === undefined) continue;
    for (const charge of chargesOf(card, tx)) {
      if (charge.period === null || charge.period <= after) continue;
      let month = byPeriod.get(charge.period);
      if (month === undefined) {
        month = { byCurrency: { ARS: 0, USD: 0 }, installments: 0, singles: 0 };
        byPeriod.set(charge.period, month);
      }
      addTo(month.byCurrency, tx.currency, charge.amountMinor);
      addTo(total, tx.currency, charge.amountMinor);
      if (charge.count > 1) month.installments += 1;
      else month.singles += 1;
      if (tx.currency === 'USD') hasUsd = true;
    }
  }

  const months = [...byPeriod]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([period, month]): CommittedMonth => ({
      period,
      byCurrency: { ...month.byCurrency },
      installments: month.installments,
      singles: month.singles,
    }));
  return { months, total, hasUsd };
}

/** Las monedas de la deuda futura: ARS siempre, USD solo si hay. */
export function committedCurrencies(committed: Committed): Currency[] {
  return CURRENCIES.filter((currency) => currency === 'ARS' || committed.hasUsd);
}
