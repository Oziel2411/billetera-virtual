// Textos de los créditos (docs/PLAN-F11.md §4, F11b). Puros: se testean sin componentes.
import { compareDates, formatMoney } from '../domain';
import type { CreditInstallment, CreditStatus, Currency, FinancialCost, LocalDate } from '../domain';

/** "15/01/2027". */
export function fullDate(date: LocalDate): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;
}

function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** "Pagada el 14/01/2027", "Pagada (sin movimiento)", "¿Se debitó?", "Vence hoy" o "Vence el 15/01/2027". */
export function installmentStateText(item: CreditInstallment, today: LocalDate): string {
  const payment = item.payment;
  if (payment !== undefined) {
    return payment.kind === 'none' ? `Pagada el ${fullDate(payment.date)} (sin movimiento)` : `Pagada el ${fullDate(payment.date)}`;
  }
  const order = compareDates(item.due, today);
  if (order < 0) return '¿Se debitó?';
  if (order === 0) return 'Vence hoy · ¿se debitó?';
  return `Vence el ${fullDate(item.due)}`;
}

/** "Cuota 3 de 12 · te quedan $ 522.000,00", o "Terminado" si no queda nada. */
export function creditProgressText(status: CreditStatus, currency: Currency): string {
  const total = status.paidCount + status.pendingCount;
  if (status.next === null) return `Terminado · ${String(total)} ${total === 1 ? 'cuota' : 'cuotas'}`;
  return `Cuota ${String(status.next.number)} de ${String(total)} · te quedan ${money(status.remainingMinor, currency)}`;
}

/** "Costo financiero: $ 96.000,00 (16 % sobre el precio de contado)" o "Sin costo financiero" (D7). */
export function financialCostText(cost: FinancialCost, currency: Currency): string {
  if (cost.costMinor <= 0) return 'Sin costo financiero';
  const percent = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 }).format(cost.percent);
  return `Costo financiero: ${money(cost.costMinor, currency)} (${percent} % sobre el precio de contado)`;
}

/** Antes de guardar: "1 cuota de $ 3.000,00, vence el 10/01/2027" o "12 cuotas de $ 58.000,00, del … al …". */
export function scheduleText(amounts: readonly number[], dues: readonly LocalDate[], currency: Currency): string {
  const first = dues[0];
  const last = dues[dues.length - 1];
  const amount = amounts[amounts.length - 1];
  if (first === undefined || last === undefined || amount === undefined) return '';
  if (dues.length === 1) return `1 cuota de ${money(amount, currency)}, vence el ${fullDate(first)}`;
  const same = amounts.every((value) => value === amount);
  const each = same ? `${String(dues.length)} cuotas de ${money(amount, currency)}` : `${String(dues.length)} cuotas`;
  return `${each}, del ${fullDate(first)} al ${fullDate(last)}`;
}

/** "Ahorraste $ 36.000,00" (D6). */
export function savingText(savingMinor: number, currency: Currency): string {
  return `Ahorraste ${money(savingMinor, currency)}`;
}

/** "Cuota 1 de 12" o "Cuotas 5 a 12 de 12". */
export function installmentsRangeText(first: number, last: number, total: number): string {
  return first === last
    ? `Cuota ${String(first)} de ${String(total)}`
    : `Cuotas ${String(first)} a ${String(last)} de ${String(total)}`;
}
