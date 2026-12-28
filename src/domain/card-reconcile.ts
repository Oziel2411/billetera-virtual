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
 *
 * El "próximo cierre" es una estimación del banco: no pisa las fechas que el resumen siguiente ya tiene, ni
 * las de uno con compras importadas (R5). Con resúmenes en cualquier orden, movería de mes lo que ya estaba.
 */
export function planStatementDates(
  card: Card,
  period: YearMonth,
  dates: StatementHeaderDates,
  payments: Parameters<typeof setStatementDates>[4],
  minimum: StatementMinimumPayment | null = null,
  transactions: readonly Transaction[] = [],
  importRows: readonly ImportRow[] = [],
): DatesPlan {
  const linked = new Set<string>();
  for (const mark of importRows) if (isStatementMark(mark) && isLinked(mark)) linked.add(mark.transactionId);
  const imported = transactions.filter(
    (tx) => tx.source.kind === 'card' && tx.source.cardId === card.id && linked.has(tx.id),
  );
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
    if (item.period === next) {
      const before = current;
      const known = card.overrides.some((override) => override.period === next || override.period === shiftMonth(next, 1));
      if (known || imported.some((tx) => statementFor(before, tx.date) === next)) continue;
    }
    try {
      const updated = setStatementDates(current, item.period, item.closing, item.due, payments, item);
      if (item.period === next) {
        const before = current;
        if (imported.some((tx) => statementFor(before, tx.date) !== statementFor(updated, tx.date))) continue;
      }
      current = updated;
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

/**
 * Al cambiar un cierre (R5): "lo que falta" y los cargos importados llevan la fecha del cierre de su
 * resumen. Los que con el cierre nuevo pasarían a otro mes toman esa fecha nueva: siguen en el suyo.
 * Devuelve solo los que cambian.
 */
export function redateImported(
  before: Card,
  after: Card,
  transactions: readonly Transaction[],
  importRows: readonly ImportRow[],
): Transaction[] {
  if (before === after) return [];
  const atClosing = new Set<string>();
  for (const mark of importRows) {
    if (!isStatementMark(mark) || mark.decision !== 'imported' || !isLinked(mark)) continue;
    const parts = lineKeyParts(mark.key);
    if (parts === null || (parts.count > 1 && parts.number > 1)) atClosing.add(mark.transactionId);
  }
  const changed: Transaction[] = [];
  for (const tx of transactions) {
    if (tx.source.kind !== 'card' || tx.source.cardId !== after.id || !atClosing.has(tx.id)) continue;
    const period = statementFor(before, tx.date);
    if (period === null || closingOf(before, period) !== tx.date || statementFor(after, tx.date) === period) continue;
    const date = closingOf(after, period);
    if (date !== null) changed.push({ ...tx, date });
  }
  return changed;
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
  const note = clipNote(`${restLabel(installment.number, installment.count)}${line.reference}`);
  return { date, amountMinor, installments: remaining, note, rest: true };
}

/** "Cuotas 3 a 6 de 6 · ": el comienzo de la nota de "lo que falta". */
function restLabel(from: number, count: number): string {
  const total = String(count);
  return from === count ? `Cuota ${total} de ${total} · ` : `Cuotas ${String(from)} a ${total} de ${total} · `;
}

/** La fecha de un cargo (interés, IVA, percepción): el cierre del resumen, que cae en él. */
export function chargeDateOf(card: Card, period: YearMonth): LocalDate | null {
  return closingOf(card, period);
}

export function chargeNote(charge: StatementCharge): string {
  return clipNote(charge.label);
}

interface InstallmentKey {
  readonly last4: string;
  readonly count: number;
  readonly number: number;
  readonly voucher: string;
  readonly amountMinor: number;
}

/** Las partes de la clave de un consumo (§3.4); la referencia no puede tener `|`. `null` si es de un cargo. */
function lineKeyParts(key: string): InstallmentKey | null {
  const [, last4 = '', , , count = '', number = '', voucher = '', , amount = ''] = key.split('|');
  if (!/^[0-9]{4}$/.test(last4)) return null;
  return { last4, count: parseInt(count, 10), number: parseInt(number, 10), voucher, amountMinor: parseInt(amount, 10) };
}

function isStatementMark(mark: ImportRow): boolean {
  return mark.provider === STATEMENT_PROVIDER;
}

/**
 * Las compras en cuotas que la app ya tiene para la clave de compra de la línea (decisión 6): las de
 * una marca importada o vinculada de otra cuota, si el movimiento existe. Primero, las del mismo
 * COMPROBANTE. Una compra que ya tiene ese número de cuota en otra línea es otra compra igual del mismo
 * día (R5). Solo para cuotas: en un pago, dos compras iguales el mismo día son dos compras.
 */
function plansFor(
  line: StatementLine,
  importRows: readonly ImportRow[],
  transactions: readonly Transaction[],
  excluded: ReadonlySet<string> = new Set(),
): Transaction[] {
  const installment = line.installment;
  if (installment === null || installment.count < 2) return [];
  const byId = new Map(transactions.map((tx) => [tx.id, tx]));
  const found = new Map<string, { readonly tx: Transaction; sameVoucher: boolean }>();
  const other = new Set<string>(excluded);
  for (const mark of importRows) {
    if (!isStatementMark(mark) || !isLinked(mark) || mark.key === line.key) continue;
    if (!mark.key.startsWith(line.purchaseKey)) continue;
    const tx = byId.get(mark.transactionId);
    const parts = lineKeyParts(mark.key);
    if (tx === undefined || parts === null) continue;
    if (parts.number === installment.number) other.add(tx.id);
    const entry = found.get(tx.id) ?? { tx, sameVoucher: false };
    entry.sameVoucher ||= parts.voucher === line.voucher;
    found.set(tx.id, entry);
  }
  const plans = [...found.values()].filter((entry) => !other.has(entry.tx.id));
  return [...plans.filter((entry) => entry.sameVoucher), ...plans.filter((entry) => !entry.sameVoucher)].map(
    (entry) => entry.tx,
  );
}

/** La compra en cuotas que la app ya tiene para la línea, o `null`. */
export function planTransactionFor(
  line: StatementLine,
  importRows: readonly ImportRow[],
  transactions: readonly Transaction[],
  excluded: ReadonlySet<string> = new Set(),
): Transaction | null {
  return plansFor(line, importRows, transactions, excluded)[0] ?? null;
}

/**
 * Cómo se relaciona una cuota con una compra de la tarjeta, por la moneda, el monto y el mes (R5):
 * - `covers`: la compra ya tiene esa cuota en el resumen `period`;
 * - `extends`: la compra es "lo que falta" y empieza después: a esa compra le falta esta cuota;
 * - `null`: no coinciden.
 */
export function installmentLink(
  line: StatementLine,
  card: Card,
  tx: Transaction,
  period: YearMonth,
): 'covers' | 'extends' | null {
  const installment = line.installment;
  if (line.credit || installment === null || installment.count < 2) return null;
  if (tx.source.kind !== 'card' || tx.source.cardId !== card.id || tx.currency !== line.currency) return null;
  // Una compra con menos cuotas que MM es "lo que falta": empieza en la cuota `first`.
  const first = installment.count - tx.source.installments + 1;
  if (first < 1) return null;
  const charges = chargesOf(card, tx);
  const same = (charge: { readonly amountMinor: number } | undefined): boolean =>
    charge !== undefined && Math.abs(charge.amountMinor - line.amountMinor) < installment.count;
  if (installment.number >= first) {
    const charge = charges[installment.number - first];
    return charge?.period === period && same(charge) ? 'covers' : null;
  }
  const start = charges[0]?.period ?? null;
  if (start === null || start !== shiftMonth(period, first - installment.number)) return null;
  return same(charges[charges.length - 1]) ? 'extends' : null;
}

/**
 * "Lo que falta" con las cuotas desde la de la línea, más vieja (R5): el mismo movimiento, con más cuotas.
 * Las que ya estaban siguen en su mes y con su monto. `null` si no corresponde o si el monto no entra.
 */
export function extendPurchase(line: StatementLine, card: Card, tx: Transaction, period: YearMonth): Transaction | null {
  const installment = line.installment;
  if (installment === null || tx.source.kind !== 'card' || installmentLink(line, card, tx, period) !== 'extends') return null;
  const { number, count } = installment;
  const first = count - tx.source.installments + 1;
  const added = times(line.amountMinor, first - number);
  const closing = closingOf(card, period);
  if (added === null || closing === null) return null;
  const amountMinor = times(tx.amountMinor + added, 1);
  if (amountMinor === null) return null;
  // Con la cuota 1, la fecha real de la compra, si cae en este resumen.
  const date = number === 1 && statementFor(card, line.date) === period ? line.date : closing;
  const label = restLabel(first, count);
  const text = tx.note.startsWith(label) ? tx.note.slice(label.length) : null;
  const note = text === null ? tx.note : clipNote(number === 1 ? text : `${restLabel(number, count)}${text}`);
  return { ...tx, date, amountMinor, note, source: { ...tx.source, installments: count - number + 1 } };
}

/**
 * Al desmarcar "Ya lo cargué" (R5): la compra sin las cuotas que esa marca le había sumado. Solo con una
 * compra creada como "lo que falta" al importar una cuota posterior, y si la desmarcada es su primera cuota:
 * si no, no se sabe si la cuota ya estaba (por ejemplo, cargada a mano). `null` si no hay nada que deshacer.
 */
export function shrinkPurchase(
  mark: ImportRow,
  card: Card,
  tx: Transaction,
  importRows: readonly ImportRow[],
): Transaction | null {
  if (mark.decision !== 'matched' || !isStatementMark(mark) || mark.transactionId !== tx.id) return null;
  const own = lineKeyParts(mark.key);
  if (own === null || !(own.count > 1) || tx.source.kind !== 'card' || tx.source.cardId !== card.id) return null;
  if (own.count - tx.source.installments + 1 !== own.number) return null;
  let first = Infinity;
  let created = false;
  for (const other of importRows) {
    if (other.id === mark.id || !isStatementMark(other) || !isLinked(other) || other.transactionId !== tx.id) continue;
    const parts = lineKeyParts(other.key);
    if (parts?.count !== own.count || parts.number <= own.number) continue;
    first = Math.min(first, parts.number);
    if (other.decision === 'imported') created = true;
  }
  if (!created) return null;
  const charge = chargesOf(card, tx)[0];
  if (charge === undefined || charge.period === null) return null;
  if (!(Math.abs(charge.amountMinor - own.amountMinor) < own.count)) return null;
  const amountMinor = tx.amountMinor - own.amountMinor * (first - own.number);
  const period = shiftMonth(charge.period, first - own.number);
  const date = period === null ? null : closingOf(card, period);
  if (date === null || !Number.isSafeInteger(amountMinor) || amountMinor < 1) return null;
  const label = restLabel(own.number, own.count);
  const text = tx.note.startsWith(label) ? tx.note.slice(label.length) : own.number === 1 ? tx.note : null;
  const note = text === null ? tx.note : clipNote(`${restLabel(first, own.count)}${text}`);
  return { ...tx, date, amountMinor, note, source: { ...tx.source, installments: own.count - first + 1 } };
}

/** La compra tiene en `period` un cargo de esa moneda con el monto de la cuota (± el redondeo del reparto). */
export function hasChargeInPeriod(card: Card, tx: Transaction, period: YearMonth, line: StatementLine): boolean {
  if (tx.source.kind !== 'card' || tx.source.cardId !== card.id || tx.currency !== line.currency) return false;
  return chargesOf(card, tx).some(
    (charge) => charge.period === period && Math.abs(charge.amountMinor - line.amountMinor) < Math.max(charge.count, 1),
  );
}

/**
 * Movimientos ya vinculados a otra línea u otra fila (en disco). Los de otras cuotas (otro número, el
 * mismo MM) no cuentan: pueden ser de la misma compra, aunque la clave cambie (otra tarjeta u otro texto).
 */
export function takenTransactionIds(importRows: readonly ImportRow[], line: StatementLine): Set<string> {
  const ids = new Set<string>();
  const installment = line.installment;
  for (const mark of importRows) {
    if (!isLinked(mark)) continue;
    const parts = isStatementMark(mark) ? lineKeyParts(mark.key) : null;
    const otherInstallment =
      parts !== null &&
      installment !== null &&
      installment.count > 1 &&
      parts.count === installment.count &&
      parts.number !== installment.number;
    if (!otherInstallment) ids.add(mark.transactionId);
  }
  return ids;
}

/** Hasta cuántos días de diferencia se pregunta "¿Es esta?": una compra cargada a mano puede tener otra fecha. */
export const MATCH_DAYS = 3;

/**
 * "¿Es esta?" (decisión 7, ampliada en R5): compras de la tarjeta, en la moneda de la línea y sin
 * vincular. En un pago, del mismo monto y a ±3 días. En `NN/MM`, la que tiene esa cuota en este resumen o
 * a la que le falta (`installmentLink`), o la de MM cuotas a ±3 días con un total que difiere de cuota × MM
 * en menos de MM centavos. La de fecha más cercana primero. Solo se sugiere: el usuario confirma.
 */
export function matchCardCandidates(
  line: StatementLine,
  card: Card,
  period: YearMonth,
  transactions: readonly Transaction[],
  taken: ReadonlySet<string>,
): Transaction[] {
  if (line.credit) return [];
  const installment = line.installment;
  const distance = (tx: Transaction): number => Math.abs(daysBetween(line.date, tx.date));
  return transactions
    .filter((tx) => {
      if (tx.source.kind !== 'card' || tx.source.cardId !== card.id || tx.currency !== line.currency) return false;
      if (taken.has(tx.id)) return false;
      if (installment === null || installment.count === 1) {
        return distance(tx) <= MATCH_DAYS && tx.source.installments === 1 && tx.amountMinor === line.amountMinor;
      }
      if (installmentLink(line, card, tx, period) !== null) return true;
      const expected = line.amountMinor * installment.count;
      return (
        distance(tx) <= MATCH_DAYS &&
        tx.source.installments === installment.count &&
        Math.abs(tx.amountMinor - expected) < installment.count
      );
    })
    .sort((a, b) => distance(a) - distance(b) || (a.id < b.id ? -1 : 1));
}

/** La tarjeta de la app a la que ya se importaron resúmenes de esos últimos 4 (R5), por sus marcas. */
export function cardIdForLast4(
  last4: readonly string[],
  importRows: readonly ImportRow[],
  transactions: readonly Transaction[],
): string | null {
  const byId = new Map(transactions.map((tx) => [tx.id, tx]));
  for (let index = importRows.length - 1; index >= 0; index--) {
    const mark = importRows[index];
    if (mark === undefined || !isStatementMark(mark) || !isLinked(mark)) continue;
    if (!last4.includes(lineKeyParts(mark.key)?.last4 ?? '')) continue;
    const tx = byId.get(mark.transactionId);
    if (tx?.source.kind === 'card') return tx.source.cardId;
  }
  return null;
}

/**
 * Los días de una tarjeta nueva según su resumen (R5): de los tres cierres del PDF, el que deja aplicar
 * más fechas. Un cierre del 2 de enero que es el de diciembre no sirve como día de cierre.
 */
export function cardDaysFrom(dates: StatementHeaderDates): { readonly closingDay: number; readonly dueDay: number } {
  const day = (date: LocalDate): number => parseInt(date.slice(8, 10), 10);
  const options = [
    [dates.closing, dates.due],
    [dates.nextClosing, dates.nextDue],
    [dates.previousClosing, dates.previousDue],
  ] as const;
  let best = { closingDay: day(dates.closing), dueDay: day(dates.due) };
  let fewest = Infinity;
  for (const [closing, due] of options) {
    if (closing === null || due === null) continue;
    const days = { closingDay: day(closing), dueDay: day(due) };
    const card: Card = { id: '', name: '', ...days, archived: false, overrides: [] };
    const period = statementPeriodOf(card, dates.closing);
    if (period === null) continue;
    const skipped = planStatementDates(card, period.period, dates, []).skipped.length;
    if (skipped < fewest) {
      fewest = skipped;
      best = days;
    }
  }
  return best;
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

export interface AutoInstallment {
  readonly line: StatementLine;
  readonly transactionId: string;
  /** Una cuota más vieja que las cargadas: la compra se extiende hacia atrás (R5). */
  readonly extends?: true;
}

export interface ClassifiedStatement {
  /** Ya tienen marca: no se muestran salvo en "Ver procesadas". */
  readonly processed: readonly { readonly item: StatementLine | StatementCharge; readonly mark: ImportRow }[];
  /** Cuotas de una compra que la app ya tiene: se marcan solas al guardar (decisión 6). */
  readonly auto: readonly AutoInstallment[];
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
  const auto: AutoInstallment[] = [];
  const txById = new Map(transactions.map((tx) => [tx.id, tx]));
  const pending: StatementPending[] = [];
  const charges: StatementCharge[] = [];
  const autoTaken = new Set<string>();
  const unresolved: StatementLine[] = [];

  for (const line of statement.lines) {
    const mark = marks.get(line.key);
    if (mark !== undefined) {
      // Marcada antes de R5 como "Es esta compra", sin sumar la cuota: se suma ahora.
      const tx = isLinked(mark) && mark.decision === 'matched' ? txById.get(mark.transactionId) : undefined;
      if (tx !== undefined && !autoTaken.has(tx.id) && installmentLink(line, card, tx, period) === 'extends') {
        autoTaken.add(tx.id);
        auto.push({ line, transactionId: tx.id, extends: true });
      } else processed.push({ item: line, mark });
      continue;
    }
    // Con varias compras del mismo día, comercio y cuotas: la que coincide en monto y mes (R5).
    const plans = line.credit ? [] : plansFor(line, importRows, transactions, autoTaken);
    const covering = plans.find((tx) => hasChargeInPeriod(card, tx, period, line));
    const plan = covering ?? plans.find((tx) => installmentLink(line, card, tx, period) === 'extends');
    if (plan === undefined) {
      unresolved.push(line);
      continue;
    }
    autoTaken.add(plan.id);
    auto.push({ line, transactionId: plan.id, ...(covering === undefined ? { extends: true as const } : {}) });
  }
  // Después de repartir las que se marcan solas: una compra que ya tomó otra línea no es de esta.
  for (const line of unresolved) {
    const sameNumber = auto.filter((item) => item.line.installment?.number === line.installment?.number);
    const excluded = new Set(sameNumber.map((item) => item.transactionId));
    const plan = planTransactionFor(line, importRows, transactions, excluded);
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
