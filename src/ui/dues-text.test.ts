import { describe, expect, it } from 'vitest';
import { formatMoney, parseLocalDate } from '../domain';
import { dueAmountText, dueStateText, duesBannerText } from './dues-text';

const date = parseLocalDate('2027-01-10');

describe('textos de los vencimientos', () => {
  it('dueStateText: cada estado, en singular y plural', () => {
    expect(dueStateText({ state: 'overdue', days: -1, date })).toBe('Venció hace 1 día');
    expect(dueStateText({ state: 'overdue', days: -2, date })).toBe('Venció hace 2 días');
    expect(dueStateText({ state: 'today', days: 0, date })).toBe('Vence hoy');
    expect(dueStateText({ state: 'soon', days: 1, date })).toBe('Vence en 1 día');
    expect(dueStateText({ state: 'soon', days: 3, date })).toBe('Vence en 3 días');
    expect(dueStateText({ state: 'later', days: 20, date })).toBe('Vence el 10/01');
    expect(dueStateText({ state: 'confirm', days: 0, date })).toBe('¿Se debitó?');
  });

  it('duesBannerText: vencidos, próximos, los dos o nada', () => {
    expect(duesBannerText({ overdue: 1, confirm: 0, soon: 2 }, 5)).toBe('Vencimientos: 1 vencido y 2 en los próximos 5 días');
    expect(duesBannerText({ overdue: 2, confirm: 0, soon: 0 }, 5)).toBe('Vencimientos: 2 vencidos');
    expect(duesBannerText({ overdue: 0, confirm: 0, soon: 1 }, 10)).toBe('Vencimientos: 1 en los próximos 10 días');
    expect(duesBannerText(null, 5)).toBeNull();
    // F11b: las cuotas para confirmar.
    expect(duesBannerText({ overdue: 1, confirm: 1, soon: 2 }, 5)).toBe('Vencimientos: 1 vencido, 1 cuota para confirmar y 2 en los próximos 5 días');
    expect(duesBannerText({ overdue: 0, confirm: 3, soon: 0 }, 5)).toBe('Vencimientos: 3 cuotas para confirmar');
  });

  it('dueAmountText: solo las monedas con saldo', () => {
    const ars = formatMoney({ amountMinor: 1_200_00, currency: 'ARS' });
    const usd = formatMoney({ amountMinor: 20_00, currency: 'USD' });
    expect(dueAmountText({ ARS: 1_200_00, USD: 0 })).toBe(ars);
    expect(dueAmountText({ ARS: 0, USD: 20_00 })).toBe(usd);
    expect(dueAmountText({ ARS: 1_200_00, USD: 20_00 })).toBe(`${ars} + ${usd}`);
  });
});
