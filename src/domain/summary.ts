import type { Card } from './card';
import type { Category, CategoryKind } from './category';
import type { YearMonth } from './dates';
import { sourceKeyOf } from './history';
import type { SourceKey } from './history';
import { CURRENCIES } from './money';
import type { Currency } from './money';
import { monthTotals, monthView, transactionsOfMonth } from './queries';
import type { MonthTotals } from './queries';
import type { Transaction } from './transaction';

export interface CategoryShare {
  readonly categoryId: string;
  readonly amountMinor: number;
  /** Porcentaje del gasto de la moneda, de 0 a 100, sin redondear; `null` si el gasto es 0. */
  readonly percent: number | null;
}

export interface SourceShare {
  readonly key: SourceKey;
  readonly amountMinor: number;
  readonly percent: number | null;
}

export interface CurrencySummary {
  readonly income: number;
  readonly expense: number;
  /** `income - expense`; puede ser negativo. */
  readonly savings: number;
  /** `savings / income × 100`; `null` si no hubo ingresos (se muestra "—"). */
  readonly savingsRate: number | null;
  /** Solo gastos, de mayor a menor; empate por id. */
  readonly byCategory: readonly CategoryShare[];
  /** Solo gastos, por cuenta o tarjeta, de mayor a menor; empate por clave. */
  readonly bySource: readonly SourceShare[];
}

export interface MonthSummary {
  readonly byCurrency: Record<Currency, CurrencySummary>;
  /** Hay algo en USD en el mes. */
  readonly hasUsd: boolean;
  /** No hay nada que sume en el mes. */
  readonly isEmpty: boolean;
  /** Movimientos con categoría inexistente: no se suman (igual que en la lista del mes). */
  readonly unclassified: number;
}

/** Porcentaje para mostrar, con división común: nunca multiplica enteros grandes. `null` si el total es 0. */
export function percentOf(part: number, total: number): number | null {
  if (total === 0) return null;
  return (part / total) * 100;
}

function addSafe(map: Map<string, number>, key: string, amount: number): void {
  const next = (map.get(key) ?? 0) + amount;
  if (!Number.isSafeInteger(next)) throw new RangeError('El total se sale de los enteros seguros.');
  map.set(key, next);
}

function ranked(map: Map<string, number>): [string, number][] {
  return [...map].sort(([keyA, a], [keyB, b]) => {
    if (a !== b) return b - a;
    if (keyA === keyB) return 0;
    return keyA < keyB ? -1 : 1;
  });
}

interface Accumulator {
  readonly byCategory: Map<string, number>;
  readonly bySource: Map<string, number>;
  readonly sourceKeys: Map<string, SourceKey>;
}

/**
 * Cómo suman las compras con tarjeta: *flujo*, cada cargo en el mes de su resumen (como la lista del mes);
 * *consumo*, la compra entera en el mes de su fecha, aunque sea en cuotas.
 */
export type SummaryView = 'flow' | 'consumption';

interface MonthAmounts {
  readonly totals: MonthTotals;
  readonly hasUsd: boolean;
  readonly isEmpty: boolean;
  /** Cada importe del mes con el movimiento al que pertenece. */
  readonly items: readonly (readonly [Transaction, number])[];
}

/** Vista *flujo*: se deriva de `monthView`, así suma exactamente lo mismo que la lista. */
function flowAmounts(
  month: YearMonth,
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
): MonthAmounts {
  const view = monthView(month, transactions, cards, categories);
  const items: (readonly [Transaction, number])[] = [];
  for (const day of view.days) {
    for (const row of day.rows) {
      if (row.charges.length === 0) items.push([row.transaction, row.transaction.amountMinor]);
      else for (const charge of row.thisMonth) items.push([row.transaction, charge.amountMinor]);
    }
  }
  for (const charge of view.otherCharges) items.push([charge.transaction, charge.amountMinor]);
  return { totals: view.totals, hasUsd: view.hasUsd, isEmpty: view.isEmpty, items };
}

/** Vista *consumo*: cada movimiento con fecha en el mes suma su total; es `monthTotals(transactionsOfMonth(...))`. */
function consumptionAmounts(
  month: YearMonth,
  transactions: readonly Transaction[],
  categories: readonly Category[],
): MonthAmounts {
  const ofMonth = transactionsOfMonth(transactions, month);
  return {
    totals: monthTotals(ofMonth, categories),
    hasUsd: ofMonth.some((tx) => tx.currency === 'USD'),
    isEmpty: ofMonth.length === 0,
    items: ofMonth.map((tx) => [tx, tx.amountMinor] as const),
  };
}

/**
 * Resumen del mes. En *flujo* (por defecto), una fila sin cargos (cuenta o tarjeta inexistente) suma su total, una
 * compra con tarjeta suma sus cargos del mes y los cargos de compras de otros meses también. En *consumo*, cada
 * movimiento con fecha en el mes suma su total. Puede lanzar RangeError si los totales desbordan.
 */
export function monthSummary(
  month: YearMonth,
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
  view: SummaryView = 'flow',
): MonthSummary {
  const amounts =
    view === 'flow'
      ? flowAmounts(month, transactions, cards, categories)
      : consumptionAmounts(month, transactions, categories);
  const kindById = new Map<string, CategoryKind>(categories.map((c) => [c.id, c.kind]));
  const acc: Record<Currency, Accumulator> = {
    ARS: { byCategory: new Map(), bySource: new Map(), sourceKeys: new Map() },
    USD: { byCategory: new Map(), bySource: new Map(), sourceKeys: new Map() },
  };

  function addExpense(tx: Transaction, amountMinor: number): void {
    if (kindById.get(tx.categoryId) !== 'expense') return;
    const bucket = acc[tx.currency];
    addSafe(bucket.byCategory, tx.categoryId, amountMinor);
    const key = sourceKeyOf(tx.source);
    addSafe(bucket.bySource, key, amountMinor);
    bucket.sourceKeys.set(key, key);
  }

  for (const [tx, amountMinor] of amounts.items) addExpense(tx, amountMinor);

  const summaryOf = (currency: Currency): CurrencySummary => {
    const income = amounts.totals.income[currency];
    const expense = amounts.totals.expense[currency];
    const savings = income - expense;
    const bucket = acc[currency];
    return {
      income,
      expense,
      savings,
      savingsRate: percentOf(savings, income),
      byCategory: ranked(bucket.byCategory).map(([categoryId, amountMinor]) => ({
        categoryId,
        amountMinor,
        percent: percentOf(amountMinor, expense),
      })),
      bySource: ranked(bucket.bySource).flatMap(([key, amountMinor]) => {
        const sourceKey = bucket.sourceKeys.get(key);
        return sourceKey === undefined ? [] : [{ key: sourceKey, amountMinor, percent: percentOf(amountMinor, expense) }];
      }),
    };
  };

  const byCurrency = { ARS: summaryOf('ARS'), USD: summaryOf('USD') };
  return {
    byCurrency,
    hasUsd: amounts.hasUsd,
    isEmpty: amounts.isEmpty,
    unclassified: amounts.totals.unclassified,
  };
}

/** Las monedas que se muestran: ARS siempre, USD solo si hay algo. */
export function summaryCurrencies(summary: MonthSummary): Currency[] {
  return CURRENCIES.filter((currency) => currency === 'ARS' || summary.hasUsd);
}
