// Cómo se ordena una tarjeta en Tarjetas: arriba lo que hay que pagar, abajo la lista de resúmenes.
import { owes } from '../domain';
import type { StatementStatus, StatementSummary, YearMonth } from '../domain';

// El estado de un resumen vive en el dominio (`dues.ts`): también lo usan los avisos de vencimiento (F11).
export { statementStatus } from '../domain';
export type { StatementStatus, StatementSummary } from '../domain';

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
