// Marca de una fila de un reporte ya procesada (docs/PLAN-F9.md §4). Colección `importRows`.
import { InvalidEntityError, isRecord, readOneOf, readString } from './validation';

export const IMPORT_PROVIDERS = ['mercadopago', 'galicia-visa'] as const;
export type ImportProvider = (typeof IMPORT_PROVIDERS)[number];

/**
 * - `imported`: se creó un movimiento (o el ingreso agrupado de rendimientos).
 * - `matched`: "Ya lo cargué": se vinculó a un movimiento cargado a mano.
 * - `ignored`: no se creó nada (por ejemplo, una transferencia entre cuentas propias).
 * - `refunded`: una compra anulada con su reintegro, o un gasto anulado por su reintegro.
 * - `credit`: la compra con Mercado Crédito de la fila se cargó como crédito, o se vinculó a uno (F11, D9). Desde `dataVersion` 11.
 */
export const IMPORT_DECISIONS = ['imported', 'matched', 'ignored', 'refunded', 'credit'] as const;
export type ImportDecision = (typeof IMPORT_DECISIONS)[number];

export interface ImportRow {
  readonly id: string;
  readonly provider: ImportProvider;
  /** La clave de la fila (`MpRow.key`). */
  readonly key: string;
  readonly decision: ImportDecision;
  /** Obligatorio con `imported` y `matched`; no existe con las demás. */
  readonly transactionId?: string;
  /** Obligatorio con `credit`; no existe con las demás. */
  readonly creditId?: string;
}

/** Tiene movimiento vinculado. */
export function isLinked(row: ImportRow): row is ImportRow & { readonly transactionId: string } {
  return row.decision === 'imported' || row.decision === 'matched';
}

/** La fila se cargó como crédito o se vinculó a uno (D9). */
export function isCreditMark(row: ImportRow): row is ImportRow & { readonly creditId: string } {
  return row.decision === 'credit';
}

/** Valida la forma de un registro guardado. Preserva las claves desconocidas. */
export function parseImportRow(value: unknown): ImportRow {
  if (!isRecord(value)) throw new InvalidEntityError('importRow', 'root');
  const base = {
    ...value,
    id: readString(value, 'importRow', 'id'),
    provider: readOneOf(value, 'importRow', 'provider', IMPORT_PROVIDERS),
    key: readString(value, 'importRow', 'key'),
    decision: readOneOf(value, 'importRow', 'decision', IMPORT_DECISIONS),
  };
  if (base.key === '') throw new InvalidEntityError('importRow', 'key');
  if (base.decision === 'credit') {
    if (Object.hasOwn(value, 'transactionId')) throw new InvalidEntityError('importRow', 'transactionId');
    const creditId = readString(value, 'importRow', 'creditId');
    if (creditId === '') throw new InvalidEntityError('importRow', 'creditId');
    return { ...base, creditId };
  }
  if (Object.hasOwn(value, 'creditId')) throw new InvalidEntityError('importRow', 'creditId');
  const linked = base.decision === 'imported' || base.decision === 'matched';
  if (!linked) {
    if (Object.hasOwn(value, 'transactionId')) throw new InvalidEntityError('importRow', 'transactionId');
    return base;
  }
  const transactionId = readString(value, 'importRow', 'transactionId');
  if (transactionId === '') throw new InvalidEntityError('importRow', 'transactionId');
  return { ...base, transactionId };
}

/** El `SOURCE_ID` y el `TRANSACTION_TYPE` de una clave (`MpRow.key`). */
export function keyParts(key: string): { readonly sourceId: string; readonly type: string } {
  const [sourceId = '', type = ''] = key.split('|');
  return { sourceId, type };
}
