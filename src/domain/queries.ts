import { monthOf } from './dates';
import type { YearMonth } from './dates';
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
