// Textos de la importación de Mercado Pago (docs/PLAN-F9.md §3). Sin React: se testean solos.
import type { ImportDecision, MpRow } from '../domain';

const SUB_UNITS: Readonly<Record<string, string>> = {
  QR: 'Pago con QR',
  Checkouts: 'Compra online',
  Wallet: 'Pago desde la billetera',
};

const PAYMENT_METHODS: Readonly<Record<string, string>> = {
  bank_transfer: 'Transferencia desde un banco',
};

/**
 * La pista de una fila: una traducción cuando se conoce el valor, y siempre el valor crudo, para que
 * un valor nuevo de Mercado Pago se vea tal cual (nunca se resuelve solo).
 */
export function rowHint(row: MpRow): string {
  const raw = [row.type === 'SETTLEMENT' ? '' : row.type, row.paymentMethod, row.subUnit].filter((part) => part !== '');
  const label =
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
