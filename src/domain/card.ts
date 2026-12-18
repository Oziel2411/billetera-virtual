import { rulesUse } from './recurring';
import type { RecurringRule } from './recurring';
import { addDays, compareDates, isLocalDate, isYearMonth, monthOf, shiftMonth } from './dates';
import type { LocalDate, YearMonth } from './dates';
import { MAX_AMOUNT_MINOR } from './money';
import { ValidationError } from './errors';
import type { CardPayment } from './payment';
import { closingOf, dueOf, isStatementLocked, statementFor } from './statement';
import type { Transaction } from './transaction';
import {
  InvalidEntityError,
  isRecord,
  nameKey,
  normalizeName,
  readBoolean,
  readSafeInt,
  readString,
} from './validation';

export interface StatementDates {
  /** Mes en que cierra el resumen según el día aproximado. Identifica el resumen. */
  readonly period: YearMonth;
  readonly closing: LocalDate;
  readonly due: LocalDate;
  /** Pago mínimo en pesos, en centavos, leído del resumen en PDF (R4b). Desde `dataVersion` 9. */
  readonly minimumPaymentMinor?: number;
  /** Pago mínimo en dólares, en centavos, si el resumen lo trae (R4b). Desde `dataVersion` 9. */
  readonly minimumPaymentUsdMinor?: number;
}

/** El pago mínimo de un resumen (R4b): en pesos y, si hay, en dólares. */
export interface StatementMinimum {
  readonly minimumPaymentMinor?: number;
  readonly minimumPaymentUsdMinor?: number;
}

/** Las claves del pago mínimo: una app anterior a la `dataVersion` 9 no las conoce. */
export const MINIMUM_PAYMENT_KEYS = ['minimumPaymentMinor', 'minimumPaymentUsdMinor'] as const;

/** Algún resumen corregido guarda un pago mínimo. */
export function hasMinimumPayment(card: Card): boolean {
  return card.overrides.some((item) => MINIMUM_PAYMENT_KEYS.some((key) => Object.hasOwn(item, key)));
}

export interface Card {
  readonly id: string;
  readonly name: string;
  /** 1..31, aproximado. */
  readonly closingDay: number;
  /** 1..31, aproximado. */
  readonly dueDay: number;
  readonly archived: boolean;
  /** Correcciones a mano, una por período como máximo, ordenadas por período. */
  readonly overrides: readonly StatementDates[];
}

export interface CardInput {
  readonly name: string;
  readonly closingDay: number;
  readonly dueDay: number;
}

export interface CardDaysInput {
  readonly closingDay: number;
  readonly dueDay: number;
}

const MAX_DUE_GAP_DAYS = 31;
const MAX_CLOSING_DAY_IN_NEXT_MONTH = 10;

function readDate(record: Record<string, unknown>, entity: string, field: string): LocalDate {
  const text = readString(record, entity, field);
  if (!isLocalDate(text)) throw new InvalidEntityError(entity, field);
  return text;
}

function parseStatementDates(value: unknown): StatementDates {
  if (!isRecord(value)) throw new InvalidEntityError('card.overrides', 'root');
  const period = readString(value, 'card.overrides', 'period');
  if (!isYearMonth(period)) throw new InvalidEntityError('card.overrides', 'period');
  const result: StatementDates = {
    ...value,
    period,
    closing: readDate(value, 'card.overrides', 'closing'),
    due: readDate(value, 'card.overrides', 'due'),
  };
  for (const key of MINIMUM_PAYMENT_KEYS) {
    if (Object.hasOwn(value, key)) readSafeInt(value, 'card.overrides', key, { min: 0, max: MAX_AMOUNT_MINOR });
  }
  return result;
}

/** Valida la forma de un registro guardado. Preserva las claves desconocidas. */
export function parseCard(value: unknown): Card {
  if (!isRecord(value)) throw new InvalidEntityError('card', 'root');
  const overrides = value['overrides'];
  if (!Array.isArray(overrides)) throw new InvalidEntityError('card', 'overrides');
  return {
    ...value,
    id: readString(value, 'card', 'id'),
    name: readString(value, 'card', 'name'),
    closingDay: readSafeInt(value, 'card', 'closingDay', { min: 1, max: 31 }),
    dueDay: readSafeInt(value, 'card', 'dueDay', { min: 1, max: 31 }),
    archived: readBoolean(value, 'card', 'archived'),
    overrides: overrides.map((item): StatementDates => parseStatementDates(item)),
  };
}

function assertDay(day: number): void {
  if (!Number.isSafeInteger(day) || day < 1 || day > 31) throw new ValidationError('invalid-day');
}

function assertUniqueName(name: string, existing: readonly Card[], exceptId: string | undefined): void {
  const key = nameKey(name);
  const taken = existing.some(
    (other) => !other.archived && other.id !== exceptId && nameKey(other.name) === key,
  );
  if (taken) throw new ValidationError('duplicate-name');
}

export function createCard(id: string, input: CardInput, existing: readonly Card[]): Card {
  const name = normalizeName(input.name);
  assertUniqueName(name, existing, undefined);
  assertDay(input.closingDay);
  assertDay(input.dueDay);
  return { id, name, closingDay: input.closingDay, dueDay: input.dueDay, archived: false, overrides: [] };
}

export function renameCard(card: Card, rawName: string, existing: readonly Card[]): Card {
  const name = normalizeName(rawName);
  if (!card.archived) assertUniqueName(name, existing, card.id);
  return { ...card, name };
}

export function archiveCard(card: Card): Card {
  return { ...card, archived: true };
}

/**
 * Una tarjeta referenciada por compras, por pagos o por reglas recurrentes no se borra: se archiva. Las compras con cuenta
 * no cuentan.
 */
export function assertCanDeleteCard(
  id: string,
  transactions: readonly Transaction[],
  payments: readonly CardPayment[],
  rules: readonly RecurringRule[] = [],
): void {
  if (
    transactions.some((tx) => tx.source.kind === 'card' && tx.source.cardId === id) ||
    payments.some((payment) => payment.cardId === id) ||
    rulesUse(rules, (t) => t.source.kind === 'card' && t.source.cardId === id)
  ) {
    throw new ValidationError('in-use');
  }
}

/** Mover el cierre de `period` cambia lo que entra en `period` y en el siguiente: si alguno tiene pagos, queda fijo. */
function assertDatesNotPaid(card: Card, period: YearMonth, payments: readonly CardPayment[]): void {
  const after = shiftMonth(period, 1);
  if (
    isStatementLocked(payments, card.id, period) ||
    (after !== null && isStatementLocked(payments, card.id, after))
  ) {
    throw new ValidationError('statement-paid');
  }
}

/** Cada período corregido tiene que cerrar después que el anterior y antes que el siguiente (vecinos calculados). */
function assertIncreasingClosings(card: Card): void {
  for (const override of card.overrides) {
    const before = shiftMonth(override.period, -1);
    const after = shiftMonth(override.period, 1);
    const closingBefore = before === null ? null : closingOf(card, before);
    const closingAfter = after === null ? null : closingOf(card, after);
    if (closingBefore !== null && compareDates(closingBefore, override.closing) >= 0) {
      throw new ValidationError('invalid-statement-dates');
    }
    if (closingAfter !== null && compareDates(override.closing, closingAfter) >= 0) {
      throw new ValidationError('invalid-statement-dates');
    }
  }
}

function sortedOverrides(overrides: readonly StatementDates[]): StatementDates[] {
  return [...overrides].sort((a, b) => (a.period === b.period ? 0 : a.period < b.period ? -1 : 1));
}

/**
 * Corrige a mano las fechas de un resumen. El cierre tiene que caer en `period` o en los días 1 a 10 del mes
 * siguiente; el vencimiento, después del cierre y hasta 31 días después. Los cierres corregidos tienen que
 * quedar estrictamente crecientes. Si `period` o el siguiente tienen pagos: `statement-paid`.
 */
export function setStatementDates(
  card: Card,
  period: YearMonth,
  rawClosing: string,
  rawDue: string,
  payments: readonly CardPayment[],
  minimum?: StatementMinimum,
): Card {
  if (!isLocalDate(rawClosing) || !isLocalDate(rawDue)) throw new ValidationError('invalid-date');
  for (const key of MINIMUM_PAYMENT_KEYS) {
    const value = minimum?.[key];
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0 || value > MAX_AMOUNT_MINOR)) {
      throw new ValidationError('invalid-amount');
    }
  }
  if (shiftMonth(period, 0) === null) throw new ValidationError('invalid-statement-dates');
  assertDatesNotPaid(card, period, payments);
  const closing = rawClosing;
  const due = rawDue;

  const closingMonth = monthOf(closing);
  const inPeriod = closingMonth === period;
  const inNext =
    closingMonth === shiftMonth(period, 1) &&
    parseInt(closing.slice(8, 10), 10) <= MAX_CLOSING_DAY_IN_NEXT_MONTH;
  if (!inPeriod && !inNext) throw new ValidationError('invalid-statement-dates');

  if (compareDates(due, closing) <= 0) throw new ValidationError('invalid-statement-dates');
  const latestDue = addDays(closing, MAX_DUE_GAP_DAYS);
  if (latestDue !== null && compareDates(due, latestDue) > 0) {
    throw new ValidationError('invalid-statement-dates');
  }

  const next: Card = {
    ...card,
    overrides: sortedOverrides([
      ...card.overrides.filter((item) => item.period !== period),
      {
        ...card.overrides.find((item) => item.period === period),
        period,
        closing,
        due,
        ...(minimum?.minimumPaymentMinor === undefined ? {} : { minimumPaymentMinor: minimum.minimumPaymentMinor }),
        ...(minimum?.minimumPaymentUsdMinor === undefined ? {} : { minimumPaymentUsdMinor: minimum.minimumPaymentUsdMinor }),
      },
    ]),
  };
  assertIncreasingClosings(next);
  return next;
}

/** Quita la corrección de un resumen. Se rechaza si deja cierres no crecientes. */
export function clearStatementDates(card: Card, period: YearMonth, payments: readonly CardPayment[]): Card {
  assertDatesNotPaid(card, period, payments);
  const next: Card = { ...card, overrides: card.overrides.filter((item) => item.period !== period) };
  assertIncreasingClosings(next);
  return next;
}

/**
 * Cambia los días aproximados. Antes, fija como corrección las fechas actuales de cada resumen cerrado (desde el anterior a la primera
 * compra de esta tarjeta hasta el anterior al abierto, el de `today`) que no tenga corrección: lo cerrado no cambia de fecha.
 */
export function setCardDays(
  card: Card,
  input: CardDaysInput,
  transactions: readonly Transaction[],
  today: LocalDate,
  payments: readonly CardPayment[],
): Card {
  assertDay(input.closingDay);
  assertDay(input.dueDay);

  const open = statementFor(card, today);
  // Cambiar los días mueve el resumen abierto y los siguientes: si alguno tiene pagos, queda fijo.
  // Sin resumen abierto (después de 2100) no se sabe qué se movería: cualquier pago bloquea.
  const paidFromOpen = payments.some(
    (payment) => payment.cardId === card.id && (open === null || payment.statement >= open),
  );
  if (paidFromOpen) throw new ValidationError('statement-paid');
  let first: LocalDate | null = null;
  for (const tx of transactions) {
    if (tx.source.kind !== 'card' || tx.source.cardId !== card.id) continue;
    if (first === null || tx.date < first) first = tx.date;
  }
  const pinned: StatementDates[] = [];
  if (first !== null) {
    // Todos los períodos cerrados desde el anterior a la primera compra hasta el abierto (exclusive):
    // así ninguna compra migra a un período vecino sin fijar.
    let period = shiftMonth(monthOf(first), -1);
    while (period !== null && (open === null || period < open)) {
      if (!card.overrides.some((item) => item.period === period)) {
        const closing = closingOf(card, period);
        const due = dueOf(card, period);
        if (closing !== null && due !== null) pinned.push({ period, closing, due });
      }
      period = shiftMonth(period, 1);
    }
  }

  const next: Card = {
    ...card,
    closingDay: input.closingDay,
    dueDay: input.dueDay,
    overrides: sortedOverrides([...card.overrides, ...pinned]),
  };
  assertIncreasingClosings(next);
  return next;
}
