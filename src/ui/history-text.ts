// Textos de la pantalla Movimientos (docs/PLAN-R6.md, R6a). Puros: se testean sin componentes.
import { addDays, createSearch, formatDayLabel, formatMoney } from '../domain';
import type { Currency, LocalDate, Transaction } from '../domain';

/** "Hoy", "Ayer" o "Sáb 26 dic". */
export function dayHeading(date: LocalDate, today: LocalDate): string {
  if (date === today) return 'Hoy';
  if (date === addDays(today, -1)) return 'Ayer';
  const label = formatDayLabel(date);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Los gastos de un día: "$ 1.000,00 · US$ 20,00", o `null` si no hubo. */
export function dayTotalText(total: Record<Currency, number>): string | null {
  const parts = (['ARS', 'USD'] as const)
    .filter((currency) => total[currency] > 0)
    .map((currency) => formatMoney({ amountMinor: total[currency], currency }));
  return parts.length === 0 ? null : parts.join(' · ');
}

/** Lo que está activo, para el botón de los filtros plegados; `null` si no hay nada. */
export function filterSummary(query: string, filterLabel: string | null): string | null {
  const parts: string[] = [];
  if (createSearch(query) !== null) parts.push(`“${query.trim()}”`);
  if (filterLabel !== null) parts.push(filterLabel);
  return parts.length === 0 ? null : parts.join(' · ');
}

function installmentsOf(tx: Transaction): number {
  return tx.source.kind === 'card' ? tx.source.installments : 1;
}

/** La pregunta antes de borrar: avisa qué más se va o cambia. */
export function deleteQuestion(tx: Transaction): string {
  const count = installmentsOf(tx);
  if (count > 1) return `¿Borrar? Se borran las ${String(count)} cuotas`;
  return tx.creditId !== undefined ? '¿Borrar? La cuota vuelve a quedar sin pagar' : '¿Borrar?';
}

/** El mismo formato que el "Guardado: …" de la carga. */
export function deletedMessage(tx: Transaction, categoryName: string): string {
  const amount = formatMoney({ amountMinor: tx.amountMinor, currency: tx.currency });
  const count = installmentsOf(tx);
  const how = count > 1 ? ` en ${String(count)} cuotas` : '';
  return `Borrado: ${amount}${how} · ${categoryName}`;
}
