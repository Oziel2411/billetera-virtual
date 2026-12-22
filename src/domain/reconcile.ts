// Conciliación de un reporte con lo ya cargado (docs/PLAN-F9.md §3). Puro.
import type { Category } from './category';
import { daysBetween } from './dates';
import { isLinked, keyParts } from './import-row';
import { SIMILAR_DAYS } from './recurring';
import type { ImportRow } from './import-row';
import type { MpReport, MpRow } from './mp-report';
import type { Transaction } from './transaction';

export interface ProcessedRow {
  readonly row: MpRow;
  readonly mark: ImportRow;
}

export interface PendingRow {
  readonly row: MpRow;
  /** Si es el reintegro de una compra ya importada: la marca de esa compra (decisión 3). */
  readonly refundOf: (ImportRow & { readonly transactionId: string }) | null;
}

export interface ClassifiedRows {
  /** Sin resolver, de lo más nuevo a lo más viejo. */
  readonly pending: readonly PendingRow[];
  /** Parecen rendimientos (decisión 2): se proponen agrupados. */
  readonly yields: readonly MpRow[];
  /** Una compra y su reintegro dentro del archivo: se descartan solas. */
  readonly cancelledPairs: readonly (readonly [MpRow, MpRow])[];
  /** Ya tienen marca en `importRows`. */
  readonly processed: readonly ProcessedRow[];
}

const SETTLEMENT = 'SETTLEMENT';
const REFUND = 'REFUND';

/** Entrada `SETTLEMENT` sin medio de pago ni `SUB_UNIT` (V2: son rendimientos de la cuenta). */
export function looksLikeYield(row: MpRow): boolean {
  return row.direction === 'in' && row.type === SETTLEMENT && row.paymentMethod === '' && row.subUnit === '';
}

/** `PAYMENT_METHOD` de una compra con Mercado Crédito, en el formato nuevo del CSV (docs/PLAN-F11.md, V9 y D17). */
export const CONSUMER_CREDITS = 'consumer_credits';

/**
 * Una compra con Mercado Crédito: una entrada `SETTLEMENT` con `PAYMENT_METHOD=consumer_credits` (V9). No es un
 * ingreso (D9): no se carga con categoría ni se vincula a un movimiento; solo se puede ignorar.
 */
export function isConsumerCredit(row: MpRow): boolean {
  return row.direction === 'in' && row.type === SETTLEMENT && row.paymentMethodDetail === CONSUMER_CREDITS;
}

function newestFirst(a: MpRow, b: MpRow): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.time !== b.time) return a.time < b.time ? 1 : -1;
  return a.line - b.line;
}

/**
 * Reparte las filas en este orden: 1) ya procesadas, 2) pares anulados dentro del archivo,
 * 3) reintegros de una compra ya importada (quedan pendientes, con `refundOf`), 4) rendimientos,
 * 5) el resto, pendiente.
 */
export function classifyRows(report: MpReport, importRows: readonly ImportRow[]): ClassifiedRows {
  const marks = new Map(importRows.map((mark) => [mark.key, mark]));
  const processed: ProcessedRow[] = [];
  const open: MpRow[] = [];
  for (const row of report.rows) {
    const mark = marks.get(row.key);
    if (mark === undefined) open.push(row);
    else processed.push({ row, mark });
  }

  // 2. Pares: un SETTLEMENT y un REFUND sin procesar, mismo SOURCE_ID, mismo monto y sentido opuesto.
  const paired = new Set<MpRow>();
  const cancelledPairs: (readonly [MpRow, MpRow])[] = [];
  for (const refund of open) {
    if (refund.type !== REFUND || paired.has(refund)) continue;
    const purchase = open.find(
      (row) =>
        !paired.has(row) &&
        row.type === SETTLEMENT &&
        row.sourceId === refund.sourceId &&
        row.amountMinor === refund.amountMinor &&
        row.direction !== refund.direction,
    );
    if (purchase === undefined) continue;
    paired.add(purchase);
    paired.add(refund);
    cancelledPairs.push([purchase, refund]);
  }

  // 3. La compra de un reintegro, importada en un reporte anterior.
  const importedPurchases = new Map<string, ImportRow & { readonly transactionId: string }>();
  for (const mark of importRows) {
    // Las claves de otros proveedores (el resumen de tarjeta, R4) tienen otra forma.
    if (mark.provider !== 'mercadopago') continue;
    const { sourceId, type } = keyParts(mark.key);
    if (type === SETTLEMENT && mark.decision === 'imported' && isLinked(mark)) importedPurchases.set(sourceId, mark);
  }

  const pending: PendingRow[] = [];
  const yields: MpRow[] = [];
  for (const row of open) {
    if (paired.has(row)) continue;
    if (row.type === REFUND) {
      pending.push({ row, refundOf: importedPurchases.get(row.sourceId) ?? null });
      continue;
    }
    if (looksLikeYield(row)) yields.push(row);
    else pending.push({ row, refundOf: null });
  }
  pending.sort((a, b) => newestFirst(a.row, b.row));
  yields.sort(newestFirst);
  return { pending, yields, cancelledPairs, processed };
}

/**
 * Movimientos que pueden ser la misma operación (decisión 5): con cuenta y en ARS, del tipo de
 * categoría que corresponde al sentido, mismo monto, a ±1 día (±3 si lo cargó una regla recurrente,
 * docs/PLAN-F5.md decisión 8a), y sin vincular. El de fecha más
 * cercana primero. Nunca se vinculan solos: el usuario confirma.
 */
export function matchCandidates(
  row: MpRow,
  transactions: readonly Transaction[],
  categories: readonly Category[],
  linkedIds: ReadonlySet<string>,
): Transaction[] {
  const kind = row.direction === 'out' ? 'expense' : 'income';
  const kindOf = new Map(categories.map((category) => [category.id, category.kind]));
  const distance = (tx: Transaction): number | null => {
    const days = Math.abs(daysBetween(row.date, tx.date));
    const max = tx.recurringRuleId === undefined ? 1 : SIMILAR_DAYS;
    return days <= max ? days : null;
  };
  return transactions
    .filter(
      (tx) =>
        tx.source.kind === 'account' &&
        tx.currency === 'ARS' &&
        tx.amountMinor === row.amountMinor &&
        kindOf.get(tx.categoryId) === kind &&
        distance(tx) !== null &&
        !linkedIds.has(tx.id),
    )
    .sort((a, b) => {
      const byDistance = (distance(a) ?? 0) - (distance(b) ?? 0);
      if (byDistance !== 0) return byDistance;
      return a.id < b.id ? -1 : 1;
    });
}

/** Los ids de movimientos ya vinculados a una fila (con `imported` o `matched`). */
export function linkedTransactionIds(importRows: readonly ImportRow[]): Set<string> {
  const ids = new Set<string>();
  for (const mark of importRows) if (isLinked(mark)) ids.add(mark.transactionId);
  return ids;
}
