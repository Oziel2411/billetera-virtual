import { MAX_AMOUNT_MINOR } from './money';
import type { Currency, Money } from './money';

export type AmountParseReason =
  | 'empty'
  | 'invalid-chars'
  | 'malformed'
  | 'ambiguous'
  | 'bad-grouping'
  | 'too-many-decimals'
  | 'too-large';

/** El texto ingresado no es un monto válido. No se adivina ni se redondea. */
export class AmountParseError extends Error {
  override readonly name = 'AmountParseError';
  readonly reason: AmountParseReason;

  constructor(reason: AmountParseReason) {
    super(`Monto inválido: ${reason}`);
    this.reason = reason;
  }
}

const ALLOWED_CHARS = /^[0-9.,]+$/;
const PLAIN_INT = /^[0-9]+$/;
const GROUPED_INT = /^[1-9][0-9]{0,2}(\.[0-9]{3})+$/;
const AMBIGUOUS_DOT = /^[0-9]+\.[0-9]{1,2}$/;
const ZERO_CODE = 48;

/**
 * Convierte lo que escribe el usuario a centavos. La coma es el decimal (hasta 2 dígitos) y
 * el punto solo separa miles, en grupos exactos de 3. Trabaja sobre dígitos: sin `parseFloat`
 * ni `Number()` sobre texto con decimales.
 */
export function parseAmountInput(input: string): number {
  const text = input.trim();
  if (text === '') throw new AmountParseError('empty');
  if (!ALLOWED_CHARS.test(text)) throw new AmountParseError('invalid-chars');

  const pieces = text.split(',');
  if (pieces.length > 2) throw new AmountParseError('malformed');
  const intText = pieces[0] ?? '';
  const fracText = pieces[1];
  const hasComma = pieces.length === 2;

  if (intText === '' || (hasComma && fracText === '')) throw new AmountParseError('malformed');
  if (fracText !== undefined && fracText.length > 2) throw new AmountParseError('too-many-decimals');

  let intDigits: string;
  if (PLAIN_INT.test(intText)) {
    intDigits = intText;
  } else if (GROUPED_INT.test(intText)) {
    intDigits = intText.replaceAll('.', '');
  } else if (!hasComma && AMBIGUOUS_DOT.test(intText)) {
    throw new AmountParseError('ambiguous');
  } else {
    throw new AmountParseError('bad-grouping');
  }

  // Aritmética de dígitos: el acumulador nunca pasa de MAX_AMOUNT_MINOR, así que es exacto.
  let whole = 0;
  for (const char of intDigits) {
    whole = whole * 10 + (char.charCodeAt(0) - ZERO_CODE);
    if (whole > MAX_AMOUNT_MINOR) throw new AmountParseError('too-large');
  }
  let cents = 0;
  if (fracText !== undefined) {
    const tens = (fracText.charCodeAt(0) - ZERO_CODE) * 10;
    const units = fracText.length === 2 ? fracText.charCodeAt(1) - ZERO_CODE : 0;
    cents = tens + units;
  }
  const minor = whole * 100 + cents;
  if (minor > MAX_AMOUNT_MINOR) throw new AmountParseError('too-large');
  return minor;
}

const LOCALE = 'es-AR';

// Se calculan una sola vez: formatMoney se llama muchas veces por render.
const DECIMAL_SEPARATOR: string =
  new Intl.NumberFormat(LOCALE).formatToParts(1.1).find((part) => part.type === 'decimal')?.value ?? ',';

const currencyFormatters = new Map<Currency, Intl.NumberFormat>();

function currencyFormatter(currency: Currency): Intl.NumberFormat {
  let formatter = currencyFormatters.get(currency);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(LOCALE, {
      style: 'currency',
      currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
      useGrouping: true,
    });
    currencyFormatters.set(currency, formatter);
  }
  return formatter;
}

/**
 * Formato exacto, sin pasar por float: la parte entera se formatea con `Intl` y los
 * centavos se agregan como 2 dígitos. Ejemplo: `$ 1.234,56`.
 */
export function formatMoney(value: Money): string {
  const abs = Math.abs(value.amountMinor);
  const cents = abs % 100;
  const whole = (abs - cents) / 100; // división exacta: abs - cents es múltiplo de 100
  const parts = currencyFormatter(value.currency).formatToParts(whole);

  let lastInteger = -1;
  parts.forEach((part, index) => {
    if (part.type === 'integer') lastInteger = index;
  });
  const decimals = `${DECIMAL_SEPARATOR}${cents < 10 ? '0' : ''}${String(cents)}`;
  const body = parts
    .map((part, index) => (index === lastInteger ? `${part.value}${decimals}` : part.value))
    .join('');
  return value.amountMinor < 0 ? `-${body}` : body;
}

/**
 * La inversa de `parseAmountInput`: centavos a un texto que el parser acepta, sin separador de miles.
 * `123456` da `"1234,56"`, `150000` da `"1500"` y `5` da `"0,05"`. Con un monto inválido devuelve `""`.
 */
export function formatAmountInput(amountMinor: number): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return '';
  const cents = amountMinor % 100;
  const whole = (amountMinor - cents) / 100;
  if (cents === 0) return String(whole);
  return `${String(whole)},${cents < 10 ? '0' : ''}${String(cents)}`;
}
