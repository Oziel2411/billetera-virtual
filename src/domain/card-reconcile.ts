// Conciliar un resumen de tarjeta con lo ya cargado (docs/PLAN-R4.md §4). Puro.
import { MINIMUM_PAYMENT_KEYS, setStatementDates } from './card';
import type { Card, StatementDates, StatementMinimum } from './card';
import { chargesOf } from './charges';
import type { Category } from './category';
import { daysBetween, monthOf, shiftMonth } from './dates';
import type { LocalDate, YearMonth } from './dates';
import { ValidationError } from './errors';
import { STATEMENT_PROVIDER } from './galicia-visa';
import type {
  GaliciaStatement,
  StatementCharge,
  StatementHeaderDates,
  StatementLine,
  StatementMinimumPayment,
} from './galicia-visa';
import { isLinked } from './import-row';
import type { ImportRow } from './import-row';
import { MAX_AMOUNT_MINOR } from './money';
import { closingOf, dueOf, statementFor } from './statement';
import type { Transaction } from './transaction';
import { MAX_NOTE_CODEPOINTS } from './validation';

/** Más de esto entre el cierre del PDF y el que espera la app: probablemente es otra tarjeta. */
export const PERIOD_WARNING_DAYS = 20;

export interface StatementPeriod {
  readonly period: YearMonth;
  /** Días entre el cierre que espera la app y el del PDF (con signo). */
  readonly daysOff: number;
}

/**
 * El resumen de la tarjeta al que corresponde el cierre del PDF: el mes del cierre o el anterior, el
 * que tenga hoy en la app el cierre más cercano. Un cierre del 2 de enero que la app tiene en
 * diciembre sigue siendo diciembre.
 */
export function statementPeriodOf(card: Card, closing: LocalDate): StatementPeriod | null {
  let best: StatementPeriod | null = null;
  const month = monthOf(closing);
  for (const candidate of [month, shiftMonth(month, -1)]) {
    if (candidate === null) continue;
    const expected = closingOf(card, candidate);
    if (expected === null) continue;
    const daysOff = daysBetween(closing, expected);
    if (best === null || Math.abs(daysOff) < Math.abs(best.daysOff)) best = { period: candidate, daysOff };
  }
  return best;
}

export type SkippedDatesReason = 'statement-paid' | 'invalid-statement-dates';

export interface DatesPlan {
  /** La tarjeta con las fechas que se pudieron aplicar (en memoria). */
  readonly card: Card;
  /** Las correcciones que cambian algo, en orden: van al lote. */
  readonly applied: readonly StatementDates[];
  readonly skipped: readonly { readonly period: YearMonth; readonly reason: SkippedDatesReason }[];
}

/** El pago mínimo del PDF como campos de la corrección (R4b). */
function minimumFields(minimum: StatementMinimumPayment | null): StatementMinimum {
  return {
    ...(minimum?.ars == null ? {} : { minimumPaymentMinor: minimum.ars }),
    ...(minimum?.usd == null ? {} : { minimumPaymentUsdMinor: minimum.usd }),
  };
}

/** La corrección guardada ya tiene esas fechas y ese pago mínimo. */
function alreadyThere(card: Card, item: StatementDates): boolean {
  if (closingOf(card, item.period) !== item.closing || dueOf(card, item.period) !== item.due) return false;
  const saved = card.overrides.find((override) => override.period === item.period);
  return MINIMUM_PAYMENT_KEYS.every((key) => item[key] === undefined || saved?.[key] === item[key]);
}

/**
 * Las fechas del PDF como correcciones del resumen anterior (`period` − 1, R4b), de `period` y del
 * siguiente (decisión 11), en ese orden: así los cierres quedan crecientes. El pago mínimo va con
 * `period`. Una que no se puede aplicar (el resumen tiene pagos, o rompe las reglas de F4) se saltea
 * y se informa; con ella, también su pago mínimo.
 */
export function planStatementDates(
  card: Card,
  period: YearMonth,
  dates: StatementHeaderDates,
  payments: Parameters<typeof setStatementDates>[4],
  minimum: StatementMinimumPayment | null = null,
): DatesPlan {
  let current = card;
  const applied: StatementDates[] = [];
  const skipped: { period: YearMonth; reason: SkippedDatesReason }[] = [];
  const previous = shiftMonth(period, -1);
  const next = shiftMonth(period, 1);
  const wanted: StatementDates[] = [];
  if (previous !== null && dates.previousClosing !== null && dates.previousDue !== null) {
    wanted.push({ period: previous, closing: dates.previousClosing, due: dates.previousDue });
  }
  wanted.push({ period, closing: dates.closing, due: dates.due, ...minimumFields(minimum) });
  if (next !== null) wanted.push({ period: next, closing: dates.nextClosing, due: dates.nextDue });
  for (const item of wanted) {
    if (alreadyThere(current, item)) continue;
    try {
      current = setStatementDates(current, item.period, item.closing, item.due, payments, item);
      applied.push(item);
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      skipped.push({
        period: item.period,
        reason: error.code === 'statement-paid' ? 'statement-paid' : 'invalid-statement-dates',
      });
    }
  }
  return { card: current, applied, skipped };
}

/** Recorta una nota al largo máximo, por puntos de código. */
function clipNote(text: string): string {
  const points = Array.from(text.trim());
  return points.length <= MAX_NOTE_CODEPOINTS ? points.join('') : points.slice(0, MAX_NOTE_CODEPOINTS).join('');
}

export interface NewPurchase {
  readonly date: LocalDate;
  readonly amountMinor: number;
  readonly installments: number;
  readonly note: string;
  /** "Lo que falta" de una compra en cuotas que la app no tiene (decisión 6). */
  readonly rest: boolean;
}

function times(amount: number, count: number): number | null {
  const total = amount * count;
  return Number.isSafeInteger(total) && total <= MAX_AMOUNT_MINOR ? total : null;
}

/**
 * La compra que crea una línea (decisión 6). En un pago o `01/MM`: la compra completa, con la fecha
 * real. `NN/MM` con NN > 1: "lo que falta", con fecha del cierre del resumen `period` (cae en él con
 * la regla actual de `inStatement`). `null` con un crédito o un monto que no entra.
 */
export function purchaseFor(line: StatementLine, card: Card, period: YearMonth): NewPurchase | null {
  if (line.credit) return null;
  const installment = line.installment;
  if (installment === null) {
    return { date: line.date, amountMinor: line.amountMinor, installments: 1, note: clipNote(line.reference), rest: false };
  }
  if (installment.number === 1) {
    const amountMinor = times(line.amountMinor, installment.count);
    if (amountMinor === null) return null;
    return { date: line.date, amountMinor, installments: installment.count, note: clipNote(line.reference), rest: false };
  }
  const remaining = installment.count - installment.number + 1;
  const amountMinor = times(line.amountMinor, remaining);
  const date = closingOf(card, period);
  if (amountMinor === null || date === null) return null;
  const which =
    remaining === 1
      ? `Cuota ${String(installment.count)} de ${String(installment.count)}`
      : `Cuotas ${String(installment.number)} a ${String(installment.count)} de ${String(installment.count)}`;
  return { date, amountMinor, installments: remaining, note: clipNote(`${which} · ${line.reference}`), rest: true };
}

/** La fecha de un cargo (interés, IVA, percepción): el cierre del resumen, que cae en él. */
export function chargeDateOf(card: Card, period: YearMonth): LocalDate | null {
  return closingOf(card, period);
}

export function chargeNote(charge: StatementCharge): string {
  return clipNote(charge.label);
}

/** El COMPROBANTE dentro de una clave de línea (lo que sigue a la clave de compra y al número de cuota). */
function voucherOfKey(key: string, purchaseKey: string): string {
  return key.slice(purchaseKey.length).split('|')[1] ?? '';
}

function isStatementMark(mark: ImportRow): boolean {
  return mark.provider === STATEMENT_PROVIDER;
}

/**
 * La compra en cuotas que la app ya tiene para la clave de compra de la línea (decisión 6): la de
 * una marca importada o vinculada de otra cuota, si el movimiento existe. Con varias, la del mismo
 * COMPROBANTE. Solo para cuotas: en un pago, dos compras iguales el mismo día son dos compras.
 */
export function planTransactionFor(
  line: StatementLine,
  importRows: readonly ImportRow[],
  transactions: readonly Transaction[],
): Transaction | null {
  if (line.installment === null || line.installment.count < 2) return null;
  const byId = new Map(transactions.map((tx) => [tx.id, tx]));
  let fallback: Transaction | null = null;
  for (const mark of importRows) {
    if (!isStatementMark(mark) || !isLinked(mark) || mark.key === line.key) continue;
    if (!mark.key.startsWith(line.purchaseKey)) continue;
    const tx = byId.get(mark.transactionId);
    if (tx === undefined) continue;
    if (voucherOfKey(mark.key, line.purchaseKey) === line.voucher) return tx;
    fallback ??= tx;
  }
  return fallback;
}

/** La compra tiene en `period` un cargo de esa moneda con el monto de la cuota (± el redondeo del reparto). */
export function hasChargeInPeriod(card: Card, tx: Transaction, period: YearMonth, line: StatementLine): boolean {
  if (tx.source.kind !== 'card' || tx.source.cardId !== card.id || tx.currency !== line.currency) return false;
  return chargesOf(card, tx).some(
    (charge) => charge.period === period && Math.abs(charge.amountMinor - line.amountMinor) < Math.max(charge.count, 1),
  );
}

/**
 * Movimientos ya vinculados a otra línea u otra fila (en disco), salvo los de las otras cuotas de la
 * misma compra: esas pueden apuntar al mismo movimiento.
 */
export function takenTransactionIds(importRows: readonly ImportRow[], line: StatementLine): Set<string> {
  const ids = new Set<string>();
  for (const mark of importRows) {
    if (!isLinked(mark)) continue;
    const samePurchase =
      isStatementMark(mark) &&
      line.installment !== null &&
      line.installment.count > 1 &&
      mark.key.startsWith(line.purchaseKey);
    if (!samePurchase) ids.add(mark.transactionId);
  }
  return ids;
}

/**
 * "Ya lo cargué" (decisión 7): compras de la tarjeta, en la moneda de la línea, a ±1 día y sin
 * vincular. En un pago, del mismo monto. En `NN/MM`, en MM cuotas y con un total que difiere de
 * cuota × MM en menos de MM centavos. La de fecha más cercana primero.
 */
export function matchCardCandidates(
  line: StatementLine,
  cardId: string,
  transactions: readonly Transaction[],
  taken: ReadonlySet<string>,
): Transaction[] {
  if (line.credit) return [];
  const installment = line.installment;
  const distance = (tx: Transaction): number => Math.abs(daysBetween(line.date, tx.date));
  return transactions
    .filter((tx) => {
      if (tx.source.kind !== 'card' || tx.source.cardId !== cardId || tx.currency !== line.currency) return false;
      if (taken.has(tx.id) || distance(tx) > 1) return false;
      if (installment === null || installment.count === 1) {
        return tx.source.installments === 1 && tx.amountMinor === line.amountMinor;
      }
      const expected = line.amountMinor * installment.count;
      return tx.source.installments === installment.count && Math.abs(tx.amountMinor - expected) < installment.count;
    })
    .sort((a, b) => distance(a) - distance(b) || (a.id < b.id ? -1 : 1));
}

/**
 * Compras que un crédito puede anular (decisión 8): de la tarjeta, con la misma moneda y el mismo
 * monto, en el resumen `period` o en el anterior.
 */
export function cancelCandidates(
  line: StatementLine,
  card: Card,
  transactions: readonly Transaction[],
  period: YearMonth,
  taken: ReadonlySet<string>,
): Transaction[] {
  if (!line.credit) return [];
  const previous = shiftMonth(period, -1);
  return transactions.filter((tx) => {
    if (tx.source.kind !== 'card' || tx.source.cardId !== card.id || tx.currency !== line.currency) return false;
    if (tx.amountMinor !== line.amountMinor || taken.has(tx.id)) return false;
    const first = statementFor(card, tx.date);
    return first === period || (previous !== null && first === previous);
  });
}

/**
 * La categoría sugerida para una referencia (decisión 5): la del movimiento más reciente con esa misma
 * nota, si es de gasto y no está archivada. Solo se preselecciona: el usuario la ve antes de guardar.
 */
export function suggestedCategoryId(
  reference: string,
  transactions: readonly Transaction[],
  categories: readonly Category[],
): string | null {
  const note = clipNote(reference);
  const usable = new Set(categories.filter((c) => c.kind === 'expense' && !c.archived).map((c) => c.id));
  let best: Transaction | null = null;
  for (const tx of transactions) {
    if (tx.note !== note || !usable.has(tx.categoryId)) continue;
    if (best === null || tx.date > best.date) best = tx;
  }
  return best?.categoryId ?? null;
}

export interface StatementPending {
  readonly line: StatementLine;
  /** La compra que la app ya tiene para esta clave de compra: no se puede volver a crear (decisión 6). */
  readonly plan: Transaction | null;
  /** Lo que se crearía; `null` si es un crédito, si ya existe la compra o si el monto no entra. */
  readonly purchase: NewPurchase | null;
  /** Si el primer cargo de la compra nueva no cae en el resumen: dónde cae. */
  readonly outOfPeriod: YearMonth | null;
}

export interface ClassifiedStatement {
  /** Ya tienen marca: no se muestran salvo en "Ver procesadas". */
  readonly processed: readonly { readonly item: StatementLine | StatementCharge; readonly mark: ImportRow }[];
  /** Cuotas de una compra que la app ya tiene: se marcan solas al guardar (decisión 6). */
  readonly auto: readonly { readonly line: StatementLine; readonly transactionId: string }[];
  /** De lo más nuevo a lo más viejo. */
  readonly pending: readonly StatementPending[];
  readonly charges: readonly StatementCharge[];
}

/**
 * Reparte las líneas: 1) ya procesadas, 2) cuotas de una compra que ya está (se marcan solas),
 * 3) pendientes. `card` es la tarjeta con las fechas del PDF ya aplicadas, si se aplican.
 */
export function classifyStatement(
  statement: GaliciaStatement,
  card: Card,
  period: YearMonth,
  transactions: readonly Transaction[],
  importRows: readonly ImportRow[],
): ClassifiedStatement {
  const marks = new Map(importRows.map((mark) => [mark.key, mark]));
  const processed: { item: StatementLine | StatementCharge; mark: ImportRow }[] = [];
  const auto: { line: StatementLine; transactionId: string }[] = [];
  const pending: StatementPending[] = [];
  const charges: StatementCharge[] = [];
  const autoTaken = new Set<string>();

  for (const line of statement.lines) {
    const mark = marks.get(line.key);
    if (mark !== undefined) {
      processed.push({ item: line, mark });
      continue;
    }
    const plan = planTransactionFor(line, importRows, transactions);
    if (plan !== null && !line.credit && hasChargeInPeriod(card, plan, period, line) && !autoTaken.has(plan.id)) {
      autoTaken.add(plan.id);
      auto.push({ line, transactionId: plan.id });
      continue;
    }
    const purchase = plan === null ? purchaseFor(line, card, period) : null;
    const first = purchase === null ? null : statementFor(card, purchase.date);
    pending.push({ line, plan, purchase, outOfPeriod: first !== null && first !== period ? first : null });
  }
  for (const charge of statement.charges) {
    const mark = marks.get(charge.key);
    if (mark !== undefined) processed.push({ item: charge, mark });
    else charges.push(charge);
  }
  pending.sort((a, b) =>
    a.line.date !== b.line.date ? (a.line.date < b.line.date ? 1 : -1) : a.line.page - b.line.page || a.line.row - b.line.row,
  );
  return { processed, auto, pending, charges };
}
