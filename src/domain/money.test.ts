import { describe, expect, it } from 'vitest';
import { CurrencyMismatchError, add, money, subtract, totalsByCurrency } from './index';

describe('money', () => {
  it('suma de la misma moneda', () => {
    expect(add(money(150, 'ARS'), money(250, 'ARS'))).toStrictEqual(money(400, 'ARS'));
    expect(subtract(money(500, 'USD'), money(125, 'USD'))).toStrictEqual(money(375, 'USD'));
  });

  it('ARS + USD lanza CurrencyMismatchError', () => {
    expect(() => add(money(1, 'ARS'), money(1, 'USD'))).toThrow(CurrencyMismatchError);
    expect(() => subtract(money(1, 'ARS'), money(1, 'USD'))).toThrow(CurrencyMismatchError);
  });

  it('rechaza montos que no son enteros seguros', () => {
    expect(() => money(1.5, 'ARS')).toThrow(RangeError);
    expect(() => money(NaN, 'ARS')).toThrow(RangeError);
    expect(() => money(Infinity, 'ARS')).toThrow(RangeError);
    expect(() => money(Number.MAX_SAFE_INTEGER + 1, 'ARS')).toThrow(RangeError);
  });

  it('una suma que se sale de los enteros seguros lanza RangeError', () => {
    expect(() => add(money(Number.MAX_SAFE_INTEGER, 'ARS'), money(1, 'ARS'))).toThrow(RangeError);
  });

  it('totalsByCurrency separa por moneda', () => {
    expect(
      totalsByCurrency([money(100, 'ARS'), money(5, 'USD'), money(50, 'ARS'), money(5, 'USD')]),
    ).toStrictEqual({ ARS: 150, USD: 10 });
    expect(totalsByCurrency([])).toStrictEqual({ ARS: 0, USD: 0 });
  });

  it('0,1 + 0,2 en centavos da exactamente 30', () => {
    expect(add(money(10, 'ARS'), money(20, 'ARS')).amountMinor).toBe(30);
  });
});
