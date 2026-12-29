import type { Card } from './card';
import type { Category, CategoryKind } from './category';
import { chargesOf } from './charges';
import type { Charge } from './charges';
import { monthOf } from './dates';
import type { LocalDate, YearMonth } from './dates';
import { totalsByCurrency } from './money';
import type { Currency, Money } from './money';
import type { Transaction } from './transaction';

function compare(a: Transaction, b: Transaction): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1; // fecha descendente
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1; // desempate estable por id
}

/** Movimientos del mes, por fecha descendente. Devuelve un arreglo nuevo. */
export function transactionsOfMonth(
  transactions: readonly Transaction[],
  month: YearMonth,
): Transaction[] {
  return transactions.filter((tx) => monthOf(tx.date) === month).sort(compare);
}

export interface DayGroup {
  readonly date: LocalDate;
  readonly transactions: readonly Transaction[];
}

/** Agrupa por fecha y conserva el orden de primera aparición (la entrada viene de `transactionsOfMonth`). */
export function groupByDay(transactions: readonly Transaction[]): DayGroup[] {
  const byDate = new Map<LocalDate, Transaction[]>();
  for (const tx of transactions) {
    const group = byDate.get(tx.date);
    if (group === undefined) byDate.set(tx.date, [tx]);
    else group.push(tx);
  }
  return Array.from(byDate, ([date, items]) => ({ date, transactions: items }));
}

export interface MonthTotals {
  readonly expense: Record<Currency, number>;
  readonly income: Record<Currency, number>;
  /** Movimientos cuya categoría no existe: no se suman. */
  readonly unclassified: number;
}

/** Separa por `Category.kind` y por moneda con `totalsByCurrency`. Puede lanzar RangeError si desborda. */
export function monthTotals(
  transactions: readonly Transaction[],
  categories: readonly Category[],
): MonthTotals {
  const kindById = new Map<string, CategoryKind>(categories.map((c) => [c.id, c.kind]));
  const expense: Money[] = [];
  const income: Money[] = [];
  let unclassified = 0;
  for (const tx of transactions) {
    const kind = kindById.get(tx.categoryId);
    const item: Money = { amountMinor: tx.amountMinor, currency: tx.currency };
    if (kind === 'expense') expense.push(item);
    else if (kind === 'income') income.push(item);
    else unclassified += 1;
  }
  return { expense: totalsByCurrency(expense), income: totalsByCurrency(income), unclassified };
}

export interface MonthRow {
  readonly transaction: Transaction;
  /** Todos los cargos de la compra; vacío con cuenta o con una tarjeta inexistente. */
  readonly charges: readonly Charge[];
  /** Los cargos que suman en ESTE mes. */
  readonly thisMonth: readonly Charge[];
}

export interface DayRows {
  readonly date: LocalDate;
  readonly rows: readonly MonthRow[];
}

export interface MonthView {
  /** Movimientos con FECHA en el mes, por fecha descendente. */
  readonly days: readonly DayRows[];
  /** Cargos del período del mes de compras con fecha en otro mes. */
  readonly otherCharges: readonly Charge[];
  readonly totals: MonthTotals;
  /** Hay algo en USD en los días o en `otherCharges`. */
  readonly hasUsd: boolean;
  /** No hay días ni `otherCharges`. */
  readonly isEmpty: boolean;
}

function compareCharges(a: Charge, b: Charge): number {
  const byDate = compare(a.transaction, b.transaction);
  return byDate !== 0 ? byDate : a.number - b.number;
}

/**
 * Vista *flujo* del mes: un movimiento con cuenta suma en el mes de su fecha; un cargo de tarjeta
 * (un pago o una cuota) suma en el mes de su resumen; una compra con tarjeta inexistente suma por fecha.
 * Puede lanzar RangeError si los totales desbordan.
 */
export function monthView(
  month: YearMonth,
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
): MonthView {
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const kindById = new Map<string, CategoryKind>(categories.map((c) => [c.id, c.kind]));
  const rowByDate = new Map<LocalDate, MonthRow[]>();
  const dateOrder: LocalDate[] = [];
  const otherCharges: Charge[] = [];
  const expense: Money[] = [];
  const income: Money[] = [];
  let unclassified = 0;
  let hasUsd = false;

  function addToTotals(tx: Transaction, amountMinor: number): void {
    const kind = kindById.get(tx.categoryId);
    const item: Money = { amountMinor, currency: tx.currency };
    if (kind === 'expense') expense.push(item);
    else if (kind === 'income') income.push(item);
    else unclassified += 1;
  }

  for (const tx of [...transactions].sort(compare)) {
    const card = tx.source.kind === 'card' ? cardById.get(tx.source.cardId) : undefined;
    const charges = card === undefined ? [] : chargesOf(card, tx);
    const thisMonth = charges.filter((charge) => charge.period === month);
    const dateInMonth = monthOf(tx.date) === month;

    if (card === undefined) {
      // Cuenta o tarjeta inexistente: suma una sola vez, por fecha.
      if (!dateInMonth) continue;
      addToTotals(tx, tx.amountMinor);
    } else {
      for (const charge of thisMonth) addToTotals(tx, charge.amountMinor);
      if (!dateInMonth) otherCharges.push(...thisMonth);
    }

    if (dateInMonth) {
      const row: MonthRow = { transaction: tx, charges, thisMonth };
      const rows = rowByDate.get(tx.date);
      if (rows === undefined) {
        rowByDate.set(tx.date, [row]);
        dateOrder.push(tx.date);
      } else rows.push(row);
      if (tx.currency === 'USD') hasUsd = true;
    }
  }
  if (otherCharges.some((charge) => charge.transaction.currency === 'USD')) hasUsd = true;
  otherCharges.sort(compareCharges);

  const days = dateOrder.map((date): DayRows => ({ date, rows: rowByDate.get(date) ?? [] }));
  return {
    days,
    otherCharges,
    totals: { expense: totalsByCurrency(expense), income: totalsByCurrency(income), unclassified },
    hasUsd,
    isEmpty: days.length === 0 && otherCharges.length === 0,
  };
}

/**
 * Los gastos de un día en vista *flujo*, por moneda: con cuenta (o con una tarjeta inexistente) suma el
 * movimiento entero; con tarjeta suma solo los cargos de este mes. Los ingresos y lo que no tiene una
 * categoría válida no suman. Es para las filas de `monthView`: las de `searchHistory` traen `thisMonth` vacío.
 * Puede lanzar RangeError si desborda.
 */
export function dayTotal(rows: readonly MonthRow[], categories: readonly Category[]): Record<Currency, number> {
  const kindById = new Map<string, CategoryKind>(categories.map((c) => [c.id, c.kind]));
  const items: Money[] = [];
  for (const { transaction, charges, thisMonth } of rows) {
    if (kindById.get(transaction.categoryId) !== 'expense') continue;
    const amounts = charges.length === 0 ? [transaction.amountMinor] : thisMonth.map((charge) => charge.amountMinor);
    for (const amountMinor of amounts) items.push({ amountMinor, currency: transaction.currency });
  }
  return totalsByCurrency(items);
}
