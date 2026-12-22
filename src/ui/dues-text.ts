// Textos de los vencimientos (docs/PLAN-F11.md §4, F11a). Puros: se testean sin componentes.
import { formatMoney } from '../domain';
import type { DueItem, DuesCount, LocalDate } from '../domain';

/** "10/01". */
function shortDate(date: LocalDate): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

/** "Venció hace 2 días", "Vence hoy", "Vence en 3 días" o "Vence el 10/01": siempre con texto (D12). */
export function dueStateText(item: Pick<DueItem, 'state' | 'days' | 'date'>): string {
  switch (item.state) {
    case 'overdue':
      return item.days === -1 ? 'Venció hace 1 día' : `Venció hace ${String(-item.days)} días`;
    case 'confirm':
      return '¿Se debitó?';
    case 'today':
      return 'Vence hoy';
    case 'soon':
      return item.days === 1 ? 'Vence en 1 día' : `Vence en ${String(item.days)} días`;
    case 'later':
      return `Vence el ${shortDate(item.date)}`;
    default: {
      const _exhaustive: never = item.state;
      return _exhaustive;
    }
  }
}

/**
 * "Vencimientos: 1 vencido, 1 cuota para confirmar y 2 en los próximos 5 días", o `null` si no hay nada que
 * avisar (D13).
 */
export function duesBannerText(count: DuesCount | null, windowDays: number): string | null {
  if (count === null) return null;
  const parts: string[] = [];
  if (count.overdue > 0) parts.push(count.overdue === 1 ? '1 vencido' : `${String(count.overdue)} vencidos`);
  if (count.confirm > 0) {
    parts.push(count.confirm === 1 ? '1 cuota para confirmar' : `${String(count.confirm)} cuotas para confirmar`);
  }
  if (count.soon > 0) parts.push(`${String(count.soon)} en los próximos ${String(windowDays)} días`);
  const last = parts.pop() ?? '';
  return `Vencimientos: ${parts.length === 0 ? last : `${parts.join(', ')} y ${last}`}`;
}

/** El monto de cada moneda con algo para pagar: "$ 12.000,00 + US$ 20,00". */
export function dueAmountText(amounts: DueItem['amounts']): string {
  return (['ARS', 'USD'] as const)
    .filter((currency) => amounts[currency] > 0)
    .map((currency) => formatMoney({ amountMinor: amounts[currency], currency }))
    .join(' + ');
}
