import type { Category, CategoryKind } from './category';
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
