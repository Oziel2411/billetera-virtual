// Textos de la importación de Mercado Pago (docs/PLAN-F9.md §3). Sin React: se testean solos.
import { isConsumerCredit } from '../domain';
import type { ImportDecision, MpRow } from '../domain';

const SUB_UNITS: Readonly<Record<string, string>> = {
  QR: 'Pago con QR',
  Checkouts: 'Compra online',
  Wallet: 'Pago desde la billetera',
};

/** D9 de docs/PLAN-F11.md: una compra con Mercado Crédito no es un ingreso. */
export const CONSUMER_CREDIT_HINT = 'Compra con Mercado Crédito: no es un ingreso. Cargala como crédito o ignorala';

const PAYMENT_METHODS: Readonly<Record<string, string>> = {
  bank_transfer: 'Transferencia desde un banco',
};

/**
 * La pista de una fila: una traducción cuando se conoce el valor, y siempre el valor crudo, para que
 * un valor nuevo de Mercado Pago se vea tal cual (nunca se resuelve solo).
 */
export function rowHint(row: MpRow): string {
  // En el formato nuevo, PAYMENT_METHOD suele repetir PAYMENT_METHOD_TYPE (`bank_transfer`): cada valor va una vez.
  const raw = [
    ...new Set([row.type === 'SETTLEMENT' ? '' : row.type, row.paymentMethod, row.subUnit, row.paymentMethodDetail]),
  ].filter((part) => part !== '');
  const label =
    (isConsumerCredit(row) ? CONSUMER_CREDIT_HINT : undefined) ??
    (row.type === 'REFUND' ? 'Reintegro' : undefined) ??
    SUB_UNITS[row.subUnit] ??
    PAYMENT_METHODS[row.paymentMethod] ??
    (row.direction === 'out' ? 'Salida de dinero' : 'Entrada de dinero');
  return raw.length === 0 ? label : `${label} (${raw.join(' · ')})`;
}

const DECISION_LABELS: Record<ImportDecision, string> = {
  imported: 'Importada',
  matched: 'Ya estaba cargada',
  ignored: 'Ignorada',
  refunded: 'Anulada',
  credit: 'Cargada como crédito',
};

export function decisionLabel(decision: ImportDecision): string {
  return DECISION_LABELS[decision];
}

export function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}
