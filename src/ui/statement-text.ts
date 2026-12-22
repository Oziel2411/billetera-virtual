// Textos de la importación del resumen de tarjeta (docs/PLAN-R4.md §4). Sin React: se testean solos.
import { formatMoney } from '../domain';
import type { CategoryInput, PendingMinimum, StatementLine } from '../domain';

/** La categoría que la app propone para intereses, IVA y percepciones (decisión 9). */
export const CHARGES_CATEGORY: CategoryInput = { name: 'Cargos de tarjeta', icon: '🏦', kind: 'expense' };

export function installmentLabel(line: StatementLine): string {
  const installment = line.installment;
  if (installment === null || installment.count === 1) return 'En un pago';
  return `Cuota ${String(installment.number)} de ${String(installment.count)}`;
}

/** El monto de una línea, con `+` si es una devolución o una bonificación. */
export function lineAmount(line: StatementLine): string {
  return `${line.credit ? '+ ' : ''}${formatMoney({ amountMinor: line.amountMinor, currency: line.currency })}`;
}

/** La cotización de una transferencia de deuda, en milésimos (`TC1450,000` → "$ 1.450,000"). */
export function rateLabel(rateMilli: number): string {
  const units = Math.floor(rateMilli / 1000);
  const thousandths = String(rateMilli % 1000).padStart(3, '0');
  return `$ ${String(units).replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${thousandths}`;
}

/** "$ 12.345,00" (y "US$ 12,34" si hay), o vacío si no hay mínimo (R4b). */
export function minimumAmounts(ars: number | undefined, usd: number | undefined): string {
  return [
    ars === undefined ? null : formatMoney({ amountMinor: ars, currency: 'ARS' }),
    usd === undefined ? null : formatMoney({ amountMinor: usd, currency: 'USD' }),
  ]
    .filter((text) => text !== null)
    .join(' y ');
}

/** "Pago mínimo: $ 12.000,00", o "Falta para el mínimo: $ 7.000,00" si ya se pagó una parte. */
export function pendingMinimumText(minimum: PendingMinimum): string {
  const amounts = minimumAmounts(minimum.minimumPaymentMinor, minimum.minimumPaymentUsdMinor);
  return `${minimum.partial ? 'Falta para el mínimo' : 'Pago mínimo'}: ${amounts}`;
}

/** ", pago mínimo $ 12.345,00", o vacío si no hay mínimo. */
export function minimumLabel(ars: number | undefined, usd: number | undefined): string {
  const amounts = minimumAmounts(ars, usd);
  return amounts === '' ? '' : `, pago mínimo ${amounts}`;
}
