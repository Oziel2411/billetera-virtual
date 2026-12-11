import { describe, expect, it } from 'vitest';
import { AmountParseError, MAX_AMOUNT_MINOR, formatAmountInput, formatMoney, money, parseAmountInput } from './index';

const nbsp = (text: string): string => text.replaceAll(' ', ' ');

describe('parseAmountInput', () => {
  it.each([
    ['1234', 123400],
    ['1234,5', 123450],
    ['1.234,56', 123456],
    ['0,01', 1],
    ['0,5', 50],
    ['1.234.567,89', 123456789],
    ['1.234', 123400],
    ['  100  ', 10000],
    ['0', 0],
    ['99999999999,99', MAX_AMOUNT_MINOR],
  ])('válido: %s -> %i', (input, expected) => {
    expect(parseAmountInput(input)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    'abc',
    '-5',
    '1e5',
    '12.5',
    '1,234',
    '1.23.4',
    '1.2345',
    ',5',
    '5,',
    '$ 100',
    '1 234',
    '1,2,3',
    '1.234,567',
    '.5',
    '12.34',
    '01.234',
    '100000000000',
    '99999999999,995',
  ])('inválido: "%s"', (input) => {
    expect(() => parseAmountInput(input)).toThrow(AmountParseError);
  });

  it('informa el motivo', () => {
    const reason = (input: string): unknown => {
      try {
        parseAmountInput(input);
      } catch (error) {
        if (error instanceof AmountParseError) return error.reason;
      }
      return undefined;
    };
    expect(reason('12.5')).toBe('ambiguous');
    expect(reason('1,234')).toBe('too-many-decimals');
    expect(reason('100000000000')).toBe('too-large');
    expect(reason('abc')).toBe('invalid-chars');
  });
});

describe('formatMoney', () => {
  it('ARS y USD', () => {
    expect(nbsp(formatMoney(money(123456, 'ARS')))).toBe('$ 1.234,56');
    const usd = nbsp(formatMoney(money(123456, 'USD')));
    expect(usd).toContain('1.234,56');
    expect(usd.replace('1.234,56', '').trim()).not.toBe(
      nbsp(formatMoney(money(123456, 'ARS'))).replace('1.234,56', '').trim(),
    );
  });

  it('cero, centavos sueltos y negativos', () => {
    expect(nbsp(formatMoney(money(0, 'ARS')))).toBe('$ 0,00');
    expect(nbsp(formatMoney(money(5, 'ARS')))).toBe('$ 0,05');
    expect(nbsp(formatMoney(money(-123456, 'ARS')))).toBe('-$ 1.234,56');
  });

  it('el entero seguro máximo se formatea sin error de float', () => {
    expect(nbsp(formatMoney(money(9_007_199_254_740_991, 'ARS')))).toBe('$ 90.071.992.547.409,91');
  });
});

describe('formatAmountInput', () => {
  it.each([
    [5, '0,05'],
    [50, '0,50'],
    [100, '1'],
    [123456, '1234,56'],
    [150000, '1500'],
    [MAX_AMOUNT_MINOR, '99999999999,99'],
  ])('%i -> %s', (minor, expected) => {
    expect(formatAmountInput(minor)).toBe(expected);
  });

  it('ida y vuelta con parseAmountInput', () => {
    for (const minor of [1, 9, 10, 99, 100, 101, 123456, 150000, 9_999_999, MAX_AMOUNT_MINOR]) {
      expect(parseAmountInput(formatAmountInput(minor))).toBe(minor);
    }
  });

  it('un monto inválido da texto vacío', () => {
    expect(formatAmountInput(-1)).toBe('');
    expect(formatAmountInput(1.5)).toBe('');
  });
});
