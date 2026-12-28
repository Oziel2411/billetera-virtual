import type { Card } from './card';
import { InvalidDateError, isYearMonth, parseLocalDate } from './dates';
import type { LocalDate, YearMonth } from './dates';
import { ValidationError } from './errors';
import { CURRENCIES, MAX_AMOUNT_MINOR, isCurrency } from './money';
import type { Currency } from './money';
import { InvalidEntityError, isRecord, readOneOf, readSafeInt, readString } from './validation';

export const DOLLAR_TYPES = ['oficial', 'mep', 'blue', 'tarjeta', 'cripto', 'otro'] as const;
export type DollarType = (typeof DOLLAR_TYPES)[number];

/** Pago en pesos de una deuda en dólares: lo pagado, la cotización y el tipo de dólar. */
export interface PaymentConversion {
  /** Pesos pagados, en centavos (> 0). */
  readonly paidArsMinor: number;
  /** Centavos de peso por 1 USD (> 0): $ 1.234,50 → 123450. */
  readonly rateMinor: number;
  readonly dollarType: DollarType;
}

export interface CardPayment {
  readonly id: string;
  readonly cardId: string;
  /** El período del resumen (el mismo de F4a/F4b). */
  readonly statement: YearMonth;
  /** Cuándo se pagó. */
  readonly date: LocalDate;
  /** Qué deuda cancela. */
  readonly debtCurrency: Currency;
  /** Cuánto cancela, en la moneda de la deuda (> 0). */
  readonly appliedMinor: number;
  /** Solo si se pagó en pesos una deuda en USD. */
  readonly conversion?: PaymentConversion;
}

export interface PaymentInput {
  readonly cardId: string;
  readonly statement: string;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly debtCurrency: Currency;
  readonly appliedMinor: number;
  readonly conversion?: PaymentConversion;
}

function invalidPayment(): never {
  throw new ValidationError('invalid-payment');
}

/**
 * Centavos de USD cancelados por `ars` centavos de pesos a `rate` centavos de peso por dólar:
 * `ars × 100 / rate`, redondeado al más cercano con la mitad hacia arriba. Solo enteros.
 * Lanza `ValidationError('invalid-payment')` si algún dato no es un entero seguro positivo
 * o si el cálculo se sale de los enteros seguros.
 */
export function usdFromArs(ars: number, rate: number): number {
  if (!Number.isSafeInteger(ars) || ars < 1 || !Number.isSafeInteger(rate) || rate < 1) invalidPayment();
  const scaled = ars * 200;
  const doubleRate = 2 * rate;
  if (!Number.isSafeInteger(scaled) || !Number.isSafeInteger(scaled + rate) || !Number.isSafeInteger(doubleRate)) {
    invalidPayment();
  }
  return Math.floor((scaled + rate) / doubleRate);
}

/** Centavos de pesos que cuestan `usd` centavos de dólar a `rate` centavos de peso por dólar, al más cercano (R5). */
export function arsForUsd(usd: number, rate: number): number {
  if (!Number.isSafeInteger(usd) || usd < 1 || !Number.isSafeInteger(rate) || rate < 1) invalidPayment();
  const scaled = usd * rate;
  if (!Number.isSafeInteger(scaled + 50)) invalidPayment();
  return Math.floor((scaled + 50) / 100);
}

function parseConversion(value: unknown): PaymentConversion {
  if (!isRecord(value)) throw new InvalidEntityError('payment.conversion', 'root');
  return {
    ...value,
    paidArsMinor: readSafeInt(value, 'payment.conversion', 'paidArsMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
    rateMinor: readSafeInt(value, 'payment.conversion', 'rateMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
    dollarType: readOneOf(value, 'payment.conversion', 'dollarType', DOLLAR_TYPES),
  };
}

/** Valida la forma de un registro guardado. Preserva las claves desconocidas (también en `conversion`). */
export function parsePayment(value: unknown): CardPayment {
  if (!isRecord(value)) throw new InvalidEntityError('payment', 'root');
  const statement = readString(value, 'payment', 'statement');
  if (!isYearMonth(statement)) throw new InvalidEntityError('payment', 'statement');
  let date: LocalDate;
  try {
    date = parseLocalDate(readString(value, 'payment', 'date'));
  } catch (error) {
    if (error instanceof InvalidDateError) throw new InvalidEntityError('payment', 'date');
    throw error;
  }
  const debtCurrency = readOneOf(value, 'payment', 'debtCurrency', CURRENCIES);
  const base = {
    ...value,
    id: readString(value, 'payment', 'id'),
    cardId: readString(value, 'payment', 'cardId'),
    statement,
    date,
    debtCurrency,
    appliedMinor: readSafeInt(value, 'payment', 'appliedMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
  };
  const raw = value['conversion'];
  if (raw === undefined) return base;
  // Una conversión solo tiene sentido pagando en pesos una deuda en dólares.
  if (debtCurrency !== 'USD') throw new InvalidEntityError('payment', 'conversion');
  return { ...base, conversion: parseConversion(raw) };
}

function isPositiveAmount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_AMOUNT_MINOR;
}

export function createPayment(id: string, input: PaymentInput, cards: readonly Card[]): CardPayment {
  if (!cards.some((card) => card.id === input.cardId)) throw new ValidationError('unknown-card');
  if (!isYearMonth(input.statement)) invalidPayment();
  if (!isCurrency(input.debtCurrency)) invalidPayment();
  if (!isPositiveAmount(input.appliedMinor)) invalidPayment();
  let date: LocalDate;
  try {
    date = parseLocalDate(input.date);
  } catch (error) {
    if (error instanceof InvalidDateError) return invalidPayment();
    throw error;
  }
  const payment: CardPayment = {
    id,
    cardId: input.cardId,
    statement: input.statement,
    date,
    debtCurrency: input.debtCurrency,
    appliedMinor: input.appliedMinor,
  };
  const conversion = input.conversion;
  if (conversion === undefined) return payment;
  if (input.debtCurrency !== 'USD') invalidPayment();
  if (!isPositiveAmount(conversion.paidArsMinor) || !isPositiveAmount(conversion.rateMinor)) invalidPayment();
  if (!DOLLAR_TYPES.some((type) => type === conversion.dollarType)) invalidPayment();
  return {
    ...payment,
    conversion: {
      paidArsMinor: conversion.paidArsMinor,
      rateMinor: conversion.rateMinor,
      dollarType: conversion.dollarType,
    },
  };
}
