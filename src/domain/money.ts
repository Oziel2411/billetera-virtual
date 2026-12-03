import { CurrencyMismatchError } from './errors';

export const CURRENCIES = ['ARS', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** ≈ $ 99.999 millones, en centavos. */
export const MAX_AMOUNT_MINOR = 9_999_999_999_999;

export interface Money {
  readonly amountMinor: number;
  readonly currency: Currency;
}

export function isCurrency(value: string): value is Currency {
  return CURRENCIES.some((currency) => currency === value);
}

/** `amountMinor` son centavos; tiene que ser un entero seguro. */
export function money(amountMinor: number, currency: Currency): Money {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError('El monto tiene que ser un entero seguro (en centavos).');
  }
  return { amountMinor, currency };
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new CurrencyMismatchError();
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  // Si la suma se sale de los enteros seguros, `money` lanza RangeError.
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

/** Suma por moneda: nunca entre monedas. */
export function totalsByCurrency(items: readonly Money[]): Record<Currency, number> {
  const totals: Record<Currency, number> = { ARS: 0, USD: 0 };
  for (const item of items) {
    const next = totals[item.currency] + item.amountMinor;
    if (!Number.isSafeInteger(next)) {
      throw new RangeError('El total se sale de los enteros seguros.');
    }
    totals[item.currency] = next;
  }
  return totals;
}
