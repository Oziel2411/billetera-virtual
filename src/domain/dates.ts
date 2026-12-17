export type LocalDate = string & { readonly __brand: 'LocalDate' };
export type YearMonth = string & { readonly __brand: 'YearMonth' };

export class InvalidDateError extends Error {
  override readonly name = 'InvalidDateError';

  constructor() {
    super('Fecha inválida.');
  }
}

export const DEFAULT_TIME_ZONE = 'America/Argentina/Buenos_Aires';
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
const DATE_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const MONTH_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** `YYYY-MM-DD` con fecha real (bisiestos) y año 2000–2100. Sin usar `Date`. */
export function isLocalDate(text: string): text is LocalDate {
  const match = DATE_RE.exec(text);
  if (match === null) return false;
  const year = parseInt(match[1] ?? '', 10);
  const month = parseInt(match[2] ?? '', 10);
  const day = parseInt(match[3] ?? '', 10);
  return (
    year >= MIN_YEAR &&
    year <= MAX_YEAR &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}

export function parseLocalDate(text: string): LocalDate {
  if (isLocalDate(text)) return text;
  throw new InvalidDateError();
}

/** "Hoy" en la zona horaria dada, con un reloj inyectado (`now`). */
export function todayIn(now: Date, timeZone: string = DEFAULT_TIME_ZONE): LocalDate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const pick = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return parseLocalDate(`${pick('year')}-${pick('month')}-${pick('day')}`);
}

export function isYearMonth(text: string): text is YearMonth {
  return MONTH_RE.test(text);
}

export function monthOf(date: LocalDate): YearMonth {
  const month = date.slice(0, 7);
  if (isYearMonth(month)) return month;
  throw new InvalidDateError();
}

const DAY_NAMES = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'] as const;
const MONTH_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'] as const;
const MONTH_LONG = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

function splitMonth(month: YearMonth): { year: number; month: number } {
  return { year: parseInt(month.slice(0, 4), 10), month: parseInt(month.slice(5, 7), 10) };
}

/** Mes desplazado `delta` meses. `null` si sale de 2000-01..2100-12 o si `delta` no es entero. */
export function shiftMonth(month: YearMonth, delta: number): YearMonth | null {
  if (!Number.isSafeInteger(delta)) return null;
  const { year, month: m } = splitMonth(month);
  const index = year * 12 + (m - 1) + delta;
  const newYear = Math.floor(index / 12);
  const newMonth = (index % 12) + 1;
  if (newYear < MIN_YEAR || newYear > MAX_YEAR) return null;
  const text = `${String(newYear).padStart(4, '0')}-${String(newMonth).padStart(2, '0')}`;
  return isYearMonth(text) ? text : null;
}

/** 'mar 1 dic'. Nombres fijos en el código, sin Intl: no depende del ICU ni de la zona horaria del proceso. */
export function formatDayLabel(date: LocalDate): string {
  const year = parseInt(date.slice(0, 4), 10);
  const month = parseInt(date.slice(5, 7), 10);
  const day = parseInt(date.slice(8, 10), 10);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return `${DAY_NAMES[weekday] ?? ''} ${String(day)} ${MONTH_SHORT[month - 1] ?? ''}`;
}

/** 'diciembre 2026'. */
export function formatMonthLabel(month: YearMonth): string {
  const { year, month: m } = splitMonth(month);
  return `${MONTH_LONG[m - 1] ?? ''} ${String(year)}`;
}


/** Último día del mes (28 a 31, con bisiestos). */
export function lastDayOfMonth(month: YearMonth): number {
  const { year, month: m } = splitMonth(month);
  return daysInMonth(year, m);
}

/** Lleva un día 1..31 al largo del mes: el 31 pasa a 30, 29 o 28 según corresponda. */
export function clampDay(month: YearMonth, day: number): number {
  return Math.min(Math.max(day, 1), lastDayOfMonth(month));
}

function formatParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Fecha del día `day` (ajustado al largo del mes) de `month`. `null` si cae fuera de 2000–2100. */
export function dateIn(month: YearMonth, day: number): LocalDate | null {
  if (!Number.isSafeInteger(day)) return null;
  const { year, month: m } = splitMonth(month);
  const text = formatParts(year, m, clampDay(month, day));
  return isLocalDate(text) ? text : null;
}

/** Fecha desplazada `n` días (puede ser negativo). `null` si sale de 2000–2100 o si `n` no es entero. */
export function addDays(date: LocalDate, n: number): LocalDate | null {
  if (!Number.isSafeInteger(n)) return null;
  const year = parseInt(date.slice(0, 4), 10);
  const month = parseInt(date.slice(5, 7), 10);
  const day = parseInt(date.slice(8, 10), 10);
  const shifted = new Date(Date.UTC(year, month - 1, day + n));
  if (Number.isNaN(shifted.getTime())) return null;
  const text = formatParts(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
  return isLocalDate(text) ? text : null;
}

/** Negativo, cero o positivo según `a` sea anterior, igual o posterior a `b`. */
export function compareDates(a: LocalDate, b: LocalDate): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Fecha y hora local (`HH:MM`, de 00:00 a 23:59). */
export interface LocalInstant {
  readonly date: LocalDate;
  readonly time: string;
}

const INSTANT_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})\.([0-9]{3})([+-])([0-9]{2}):([0-9]{2})$/;

/**
 * Un instante ISO con offset (`2026-12-06T23:30:00.000-04:00`) en fecha y hora de `timeZone`.
 * El offset es real (docs/PLAN-F9.md, V1): las 23:30 a −04:00 son las 00:30 del día siguiente en
 * Buenos Aires. `null` si el texto no tiene exactamente esa forma, si un campo está fuera de rango o
 * si la fecha local cae fuera de 2000–2100.
 */
export function instantToLocal(text: string, timeZone: string = DEFAULT_TIME_ZONE): LocalInstant | null {
  const match = INSTANT_RE.exec(text);
  if (match === null) return null;
  const n = (index: number): number => parseInt(match[index] ?? '', 10);
  const [year, month, day, hour, minute, second, millis] = [n(1), n(2), n(3), n(4), n(5), n(6), n(7)];
  const [offsetHours, offsetMinutes] = [n(9), n(10)];
  if (!isLocalDate(text.slice(0, 10))) return null;
  if (hour > 23 || minute > 59 || second > 59 || offsetHours > 14 || offsetMinutes > 59) return null;
  const sign = match[8] === '-' ? -1 : 1;
  const offsetMs = sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  const instant = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMs);
  if (Number.isNaN(instant.getTime())) return null;
  let date: LocalDate;
  try {
    date = todayIn(instant, timeZone);
  } catch (error) {
    if (error instanceof InvalidDateError) return null;
    throw error;
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const pick = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  const time = `${pick('hour')}:${pick('minute')}`;
  return /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time) ? { date, time } : null;
}

/**
 * Fecha del día `day` (ajustado al largo del mes) del mes `month` (1..12) de `year`: el 29 de
 * febrero es el 28 en un año no bisiesto. `null` si algo es inválido o cae fuera de 2000–2100.
 */
export function yearlyDate(year: number, month: number, day: number): LocalDate | null {
  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month) || month < 1 || month > 12) return null;
  const text = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  return isYearMonth(text) ? dateIn(text, day) : null;
}

function utcDays(date: LocalDate): number {
  const year = parseInt(date.slice(0, 4), 10);
  const month = parseInt(date.slice(5, 7), 10);
  const day = parseInt(date.slice(8, 10), 10);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

/** Días de `a` a `b` (negativo si `b` es anterior). */
export function daysBetween(a: LocalDate, b: LocalDate): number {
  return Math.round(utcDays(b) - utcDays(a));
}

/** Meses de `from` a `to` (F6): 0 si es el mismo mes, negativo si `to` es anterior. */
export function monthsBetween(from: YearMonth, to: YearMonth): number {
  const a = splitMonth(from);
  const b = splitMonth(to);
  return b.year * 12 + b.month - (a.year * 12 + a.month);
}

const SHORT_DATE_RE = /^([0-9]{2})-([0-9]{2})-([0-9]{2})$/;
const SHORT_MONTH_DATE_RE = /^([0-9]{2})-([A-Za-z]{3})-([0-9]{2})$/;
/** Meses abreviados en español, como los escribe el resumen de Galicia ("29-Oct-26"). "Set" también vale. */
const SPANISH_MONTHS: Readonly<Record<string, number>> = {
  ENE: 1,
  FEB: 2,
  MAR: 3,
  ABR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AGO: 8,
  SEP: 9,
  SET: 9,
  OCT: 10,
  NOV: 11,
  DIC: 12,
};

function shortYearDate(day: string, month: number, year: string): LocalDate | null {
  const text = `20${year}-${String(month).padStart(2, '0')}-${day}`;
  return isLocalDate(text) ? text : null;
}

/** `dd-mm-aa` (el detalle del resumen de Galicia, docs/PLAN-R4.md §3.2) → `20aa-mm-dd`. `null` si no es una fecha real. */
export function parseShortDate(text: string): LocalDate | null {
  const match = SHORT_DATE_RE.exec(text);
  if (match === null) return null;
  return shortYearDate(match[1] ?? '', parseInt(match[2] ?? '', 10), match[3] ?? '');
}

/** `dd-Mmm-aa` con el mes abreviado en español (la cabecera del resumen: "04-Dic-26") → `20aa-mm-dd`, o `null`. */
export function parseShortMonthDate(text: string): LocalDate | null {
  const match = SHORT_MONTH_DATE_RE.exec(text);
  if (match === null) return null;
  const month = SPANISH_MONTHS[(match[2] ?? '').toUpperCase()];
  return month === undefined ? null : shortYearDate(match[1] ?? '', month, match[3] ?? '');
}
