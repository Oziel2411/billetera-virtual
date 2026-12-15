// Reglas de gastos e ingresos recurrentes (docs/PLAN-F5.md). Puro: lo vencido se calcula, no se guarda.
import type { Category } from './category';
import {
  addDays,
  compareDates,
  dateIn,
  daysBetween,
  isLocalDate,
  isYearMonth,
  monthOf,
  parseLocalDate,
  shiftMonth,
  yearlyDate,
} from './dates';
import type { LocalDate } from './dates';
import { ValidationError } from './errors';
import { CURRENCIES, MAX_AMOUNT_MINOR } from './money';
import type { Currency } from './money';
import { createTransaction, parseTransactionSource, updateTransaction } from './transaction';
import type { Transaction, TransactionContext, TransactionSource } from './transaction';
import { InvalidEntityError, isRecord, readBoolean, readOneOf, readSafeInt, readString } from './validation';

/** Decisión 1: mensual y anual. */
export const RECURRING_FREQUENCIES = ['monthly', 'yearly'] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

/** Decisión 4: "Desde" puede ser como mucho 12 meses atrás. */
export const MAX_START_BACK_MONTHS = 12;
/** Guardia de bucle: períodos vencidos que se calculan por regla. El resto aparece al resolver estos. */
export const MAX_DUE_PER_RULE = 24;
/** Decisión 8: días de margen para "parece que ya está cargado" y para la sugerencia de F9. */
export const SIMILAR_DAYS = 3;

/** Lo que se carga cada período: como `TransactionInput`, sin fecha. Con tarjeta, siempre un pago. */
export interface RecurringTemplate {
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly categoryId: string;
  /** También es el nombre de la regla ("Alquiler"). */
  readonly note: string;
  readonly source: TransactionSource;
}

export interface RecurringSchedule {
  readonly frequency: RecurringFrequency;
  /** 1..31: se ajusta al largo del mes (el 31 en febrero es el 28 o el 29). */
  readonly day: number;
  /** 1..12, solo con `yearly`. */
  readonly month?: number;
}

export interface RecurringRule extends RecurringSchedule {
  readonly id: string;
  readonly template: RecurringTemplate;
  /** "Desde": la primera fecha posible. */
  readonly startDate: LocalDate;
  /**
   * El primer período sin resolver: `YYYY-MM` (mensual) o `YYYY` (anual). Confirmar o saltear lo
   * avanzan en la misma transacción que el movimiento: es la clave `ruleId + período`.
   */
  readonly nextPeriod: string;
  readonly paused: boolean;
}

export interface RuleInput {
  readonly template: RecurringTemplate;
  readonly frequency: RecurringFrequency;
  readonly day: number;
  readonly month?: number;
  /** `YYYY-MM-DD`. */
  readonly startDate: string;
}

/** Un período vencido de una regla, con su fecha ya ajustada. */
export interface Occurrence {
  readonly period: string;
  readonly date: LocalDate;
}

const YEAR_RE = /^[0-9]{4}$/;

export function isPeriod(frequency: RecurringFrequency, text: string): boolean {
  if (frequency === 'monthly') return isYearMonth(text);
  if (!YEAR_RE.test(text)) return false;
  const year = parseInt(text, 10);
  return year >= 2000 && year <= 2100;
}

/** La fecha de `period` según la regla. `null` si el período no es de esa frecuencia o cae fuera de rango. */
export function occurrenceDate(schedule: RecurringSchedule, period: string): LocalDate | null {
  if (!isPeriod(schedule.frequency, period)) return null;
  if (schedule.frequency === 'monthly') return isYearMonth(period) ? dateIn(period, schedule.day) : null;
  return yearlyDate(parseInt(period, 10), schedule.month ?? 0, schedule.day);
}

/** El período desplazado `delta` lugares. `null` si sale de 2000–2100. */
export function shiftPeriod(frequency: RecurringFrequency, period: string, delta: number): string | null {
  if (!isPeriod(frequency, period) || !Number.isSafeInteger(delta)) return null;
  if (frequency === 'monthly') return isYearMonth(period) ? shiftMonth(period, delta) : null;
  const next = String(parseInt(period, 10) + delta);
  return isPeriod('yearly', next) ? next : null;
}

/** El primer período cuya fecha es igual o posterior a `date`. */
export function firstPeriodFrom(schedule: RecurringSchedule, date: LocalDate): string | null {
  const period = schedule.frequency === 'monthly' ? monthOf(date) : date.slice(0, 4);
  const occurrence = occurrenceDate(schedule, period);
  if (occurrence === null) return null;
  if (compareDates(occurrence, date) >= 0) return period;
  return shiftPeriod(schedule.frequency, period, 1);
}

/** Períodos vencidos (fecha ≤ hoy) sin resolver, del más viejo al más nuevo. Una regla pausada no tiene. */
export function dueOccurrences(rule: RecurringRule, today: LocalDate): Occurrence[] {
  if (rule.paused) return [];
  const due: Occurrence[] = [];
  let period: string | null = rule.nextPeriod;
  while (period !== null && due.length < MAX_DUE_PER_RULE) {
    const date = occurrenceDate(rule, period);
    if (date === null || compareDates(date, today) > 0) break;
    due.push({ period, date });
    period = shiftPeriod(rule.frequency, period, 1);
  }
  return due;
}

/** La próxima fecha que se va a proponer (puede estar vencida). `null` si está pausada o fuera de rango. */
export function nextOccurrenceDate(rule: RecurringRule): LocalDate | null {
  return rule.paused ? null : occurrenceDate(rule, rule.nextPeriod);
}

/** Valida la forma de un registro guardado. Preserva las claves desconocidas. */
export function parseRule(value: unknown): RecurringRule {
  const entity = 'recurringRule';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const rawTemplate = value['template'];
  if (!isRecord(rawTemplate)) throw new InvalidEntityError(entity, 'template');
  const rawSource = rawTemplate['source'];
  if (!isRecord(rawSource)) throw new InvalidEntityError(entity, 'template.source');
  const source = parseTransactionSource(rawSource);
  if (source.kind === 'card' && source.installments !== 1) throw new InvalidEntityError(entity, 'template.source');
  const template: RecurringTemplate = {
    ...rawTemplate,
    amountMinor: readSafeInt(rawTemplate, entity, 'amountMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
    currency: readOneOf(rawTemplate, entity, 'currency', CURRENCIES),
    categoryId: readString(rawTemplate, entity, 'categoryId'),
    note: readString(rawTemplate, entity, 'note'),
    source,
  };
  const frequency = readOneOf(value, entity, 'frequency', RECURRING_FREQUENCIES);
  const day = readSafeInt(value, entity, 'day', { min: 1, max: 31 });
  let month: number | undefined;
  if (frequency === 'yearly') month = readSafeInt(value, entity, 'month', { min: 1, max: 12 });
  else if (Object.hasOwn(value, 'month')) throw new InvalidEntityError(entity, 'month');
  const startDate = readString(value, entity, 'startDate');
  if (!isLocalDate(startDate)) throw new InvalidEntityError(entity, 'startDate');
  const nextPeriod = readString(value, entity, 'nextPeriod');
  if (!isPeriod(frequency, nextPeriod)) throw new InvalidEntityError(entity, 'nextPeriod');
  return {
    ...value,
    id: readString(value, entity, 'id'),
    template,
    frequency,
    day,
    ...(month === undefined ? {} : { month }),
    startDate,
    nextPeriod,
    paused: readBoolean(value, entity, 'paused'),
  };
}

function checkSchedule(input: RuleInput): RecurringSchedule {
  if (!RECURRING_FREQUENCIES.some((frequency) => frequency === input.frequency)) {
    throw new ValidationError('invalid-recurring');
  }
  if (!Number.isSafeInteger(input.day) || input.day < 1 || input.day > 31) throw new ValidationError('invalid-recurring');
  if (input.frequency === 'monthly') {
    if (input.month !== undefined) throw new ValidationError('invalid-recurring');
    return { frequency: 'monthly', day: input.day };
  }
  const month = input.month;
  if (month === undefined || !Number.isSafeInteger(month) || month < 1 || month > 12) {
    throw new ValidationError('invalid-recurring');
  }
  return { frequency: 'yearly', day: input.day, month };
}

function checkStart(text: string, today: LocalDate): LocalDate {
  if (!isLocalDate(text)) throw new ValidationError('invalid-date');
  const back = shiftMonth(monthOf(today), -MAX_START_BACK_MONTHS);
  const min = back === null ? null : dateIn(back, parseInt(today.slice(8, 10), 10));
  if (min !== null && compareDates(text, min) < 0) throw new ValidationError('invalid-recurring');
  return parseLocalDate(text);
}

/**
 * Valida la plantilla con las reglas de un movimiento (cuenta en su moneda, nada archivado) y además:
 * con tarjeta, un pago y categoría de gasto (decisión 5). `prev` permite editar sin cambiar algo archivado.
 */
function checkTemplate(
  template: RecurringTemplate,
  date: LocalDate,
  ctx: TransactionContext,
  prev: Transaction | undefined,
): RecurringTemplate {
  const input = { ...template, date };
  const tx = prev === undefined ? createTransaction('rule', input, ctx) : updateTransaction(prev, input, ctx);
  if (tx.source.kind === 'card') {
    const category = ctx.categories.find((item) => item.id === tx.categoryId);
    if (tx.source.installments !== 1 || category?.kind !== 'expense') throw new ValidationError('invalid-recurring');
  }
  return {
    amountMinor: tx.amountMinor,
    currency: tx.currency,
    categoryId: tx.categoryId,
    note: tx.note,
    source: tx.source,
  };
}

export function createRule(id: string, input: RuleInput, ctx: TransactionContext, today: LocalDate): RecurringRule {
  const schedule = checkSchedule(input);
  const startDate = checkStart(input.startDate, today);
  const template = checkTemplate(input.template, startDate, ctx, undefined);
  const nextPeriod = firstPeriodFrom(schedule, startDate);
  if (nextPeriod === null) throw new ValidationError('invalid-recurring');
  return { id, template, ...schedule, startDate, nextPeriod, paused: false };
}

/**
 * Editar cambia solo lo que viene (decisión 6). La frecuencia no se cambia: se borra y se crea otra.
 * Un "Desde" posterior adelanta el cursor; uno anterior no vuelve a proponer lo ya resuelto.
 */
export function updateRule(
  prev: RecurringRule,
  input: RuleInput,
  ctx: TransactionContext,
  today: LocalDate,
): RecurringRule {
  if (input.frequency !== prev.frequency) throw new ValidationError('invalid-recurring');
  const schedule = checkSchedule(input);
  const startDate = input.startDate === prev.startDate ? prev.startDate : checkStart(input.startDate, today);
  const prevTx: Transaction = { id: prev.id, date: prev.startDate, ...prev.template };
  const template = checkTemplate(input.template, startDate, ctx, prevTx);
  const first = firstPeriodFrom(schedule, startDate);
  if (first === null) throw new ValidationError('invalid-recurring');
  return {
    ...prev,
    template: { ...prev.template, ...template },
    ...schedule,
    startDate,
    nextPeriod: first > prev.nextPeriod ? first : prev.nextPeriod,
  };
}

/**
 * Resuelve `period` (confirmado o salteado): avanza el cursor. Tiene que ser el primero sin resolver
 * y estar vencido; si no (otra pestaña, doble toque), `recurring-stale`.
 */
export function advanceRule(rule: RecurringRule, period: string, today: LocalDate): RecurringRule {
  if (rule.paused || period !== rule.nextPeriod) throw new ValidationError('recurring-stale');
  const date = occurrenceDate(rule, period);
  if (date === null || compareDates(date, today) > 0) throw new ValidationError('recurring-stale');
  const next = shiftPeriod(rule.frequency, period, 1);
  if (next === null) throw new ValidationError('invalid-recurring');
  return { ...rule, nextPeriod: next };
}

/** "Saltear los atrasados" (decisión 4): deja solo el último período vencido. */
export function skipOverdue(rule: RecurringRule, today: LocalDate): RecurringRule {
  if (rule.paused) return rule;
  const tomorrow = addDays(today, 1);
  const firstNotDue = tomorrow === null ? null : firstPeriodFrom(rule, tomorrow);
  const latest = firstNotDue === null ? null : shiftPeriod(rule.frequency, firstNotDue, -1);
  if (latest === null || latest <= rule.nextPeriod) return rule;
  return { ...rule, nextPeriod: latest };
}

export function pauseRule(rule: RecurringRule): RecurringRule {
  return { ...rule, paused: true };
}

/** Al reanudar no se proponen los períodos de la pausa (decisión 6): el cursor pasa al primero desde hoy. */
export function resumeRule(rule: RecurringRule, today: LocalDate): RecurringRule {
  const first = firstPeriodFrom(rule, today);
  const nextPeriod = first !== null && first > rule.nextPeriod ? first : rule.nextPeriod;
  return { ...rule, paused: false, nextPeriod };
}

/** Decisión 3: el monto que confirmás pasa a ser el de la regla. */
export function withAmount(rule: RecurringRule, amountMinor: number): RecurringRule {
  return { ...rule, template: { ...rule.template, amountMinor } };
}

/**
 * Decisión 8b: movimientos que parecen el mismo (misma categoría y moneda, a ±3 días), por ejemplo
 * importados del CSV. Es solo un aviso. Los cargados por una regla (esta u otra) no cuentan: dos
 * suscripciones de la misma categoría a principio de mes se avisarían una a la otra todos los meses.
 * El más cercano primero.
 */
export function similarTransactions(
  rule: RecurringRule,
  date: LocalDate,
  transactions: readonly Transaction[],
): Transaction[] {
  const distance = (tx: Transaction): number => Math.abs(daysBetween(date, tx.date));
  return transactions
    .filter(
      (tx) =>
        tx.recurringRuleId === undefined &&
        tx.categoryId === rule.template.categoryId &&
        tx.currency === rule.template.currency &&
        distance(tx) <= SIMILAR_DAYS,
    )
    .sort((a, b) => distance(a) - distance(b) || (a.id < b.id ? -1 : 1));
}

/** El nombre de la regla: su nota o, si no tiene, el nombre de la categoría. */
export function ruleLabel(rule: RecurringRule, categories: readonly Category[]): string {
  if (rule.template.note !== '') return rule.template.note;
  return categories.find((category) => category.id === rule.template.categoryId)?.name ?? 'Recurrente';
}

/** Para los `assertCanDelete*`: alguna regla usa esta cuenta, tarjeta o categoría. */
export function rulesUse(
  rules: readonly RecurringRule[],
  test: (template: RecurringTemplate) => boolean,
): boolean {
  return rules.some((rule) => test(rule.template));
}
