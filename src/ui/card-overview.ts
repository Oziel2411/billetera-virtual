// Cómo se ordena una tarjeta en Tarjetas: arriba lo que hay que pagar, abajo la lista de resúmenes.
import type { Currency, LocalDate, YearMonth } from '../domain';

/** El estado de un resumen en la lista. */
export type StatementStatus = 'next' | 'open' | 'overdue' | 'unpaid' | 'paid' | 'empty';

export interface StatementSummary {
  readonly period: YearMonth;
  /** Vencimiento del resumen (null si no se puede calcular). */
  readonly due: LocalDate | null;
  /** Cargos del resumen, por moneda. null si el total desborda. */
  readonly debt: Record<Currency, number> | null;
  /** Lo que falta pagar (cargos − pagos). null si el total desborda. */
  readonly balance: Record<Currency, number> | null;
}

/** Algo para pagar: un saldo positivo en alguna moneda. */
export function owes(balance: Record<Currency, number> | null): boolean {
  return balance !== null && (balance.ARS > 0 || balance.USD > 0);
}

/**
 * El estado de un resumen. `open` es el que está en curso (todavía no cerró) y `next` el que viene.
 * Un resumen cerrado está pagado si no queda saldo; vencido si queda saldo y ya pasó el vencimiento.
 */
export function statementStatus(summary: StatementSummary, open: YearMonth, today: LocalDate): StatementStatus {
  if (summary.period > open) return 'next';
  if (summary.period === open) return 'open';
  if (owes(summary.balance)) return summary.due !== null && summary.due < today ? 'overdue' : 'unpaid';
  const hadDebt = summary.debt !== null && (summary.debt.ARS !== 0 || summary.debt.USD !== 0);
  return hadDebt ? 'paid' : 'empty';
}

/**
 * El resumen que va arriba, "A pagar": el cerrado más viejo que todavía tiene saldo. Si no hay
 * ninguno, el que está en curso (para ver cuánto se va juntando).
 */
export function periodToPay(summaries: readonly StatementSummary[], open: YearMonth): YearMonth {
  const closedOwing = summaries
    .filter((summary) => summary.period < open && owes(summary.balance))
    .map((summary) => summary.period)
    .sort();
  return closedOwing[0] ?? open;
}

export const STATUS_LABELS: Record<StatementStatus, string> = {
  next: 'Próximo',
  open: 'En curso',
  overdue: 'Vencido',
  unpaid: 'A pagar',
  paid: 'Pagado',
  empty: 'Sin cargos',
};
