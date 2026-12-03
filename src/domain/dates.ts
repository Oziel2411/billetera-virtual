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

function isYearMonth(text: string): text is YearMonth {
  return MONTH_RE.test(text);
}

export function monthOf(date: LocalDate): YearMonth {
  const month = date.slice(0, 7);
  if (isYearMonth(month)) return month;
  throw new InvalidDateError();
}
