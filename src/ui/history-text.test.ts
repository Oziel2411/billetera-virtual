import { describe, expect, it } from 'vitest';
import { formatMoney, parseLocalDate } from '../domain';
import type { Transaction } from '../domain';
import { dayHeading, dayTotalText, deleteQuestion, deletedMessage, filterSummary } from './history-text';

const today = parseLocalDate('2026-12-29');

const base: Transaction = {
  id: 't',
  date: today,
  amountMinor: 1_200_00,
  currency: 'ARS',
  categoryId: 'c',
  note: '',
  source: { kind: 'account', accountId: 'a1' },
};
const inCard = (installments: number): Transaction => ({
  ...base,
  source: { kind: 'card', cardId: 'k1', installments },
});

describe('textos de Movimientos', () => {
  it('dayHeading: hoy, ayer y el resto con mayúscula', () => {
    expect(dayHeading(today, today)).toBe('Hoy');
    expect(dayHeading(parseLocalDate('2026-12-28'), today)).toBe('Ayer');
    expect(dayHeading(parseLocalDate('2026-12-26'), today)).toBe('Sáb 26 dic');
    expect(dayHeading(parseLocalDate('2026-12-31'), parseLocalDate('2027-01-01'))).toBe('Ayer');
  });

  it('dayTotalText: solo las monedas con gastos', () => {
    const ars = formatMoney({ amountMinor: 1_200_00, currency: 'ARS' });
    const usd = formatMoney({ amountMinor: 20_00, currency: 'USD' });
    expect(dayTotalText({ ARS: 1_200_00, USD: 0 })).toBe(ars);
    expect(dayTotalText({ ARS: 0, USD: 20_00 })).toBe(usd);
    expect(dayTotalText({ ARS: 1_200_00, USD: 20_00 })).toBe(`${ars} · ${usd}`);
    expect(dayTotalText({ ARS: 0, USD: 0 })).toBeNull();
  });

  it('filterSummary: la búsqueda, el filtro, los dos o nada', () => {
    expect(filterSummary(' café ', null)).toBe('“café”');
    expect(filterSummary('', 'Visa')).toBe('Visa');
    expect(filterSummary('café', 'Súper · Visa')).toBe('“café” · Súper · Visa');
    expect(filterSummary('', null)).toBeNull();
    expect(filterSummary('   ', null)).toBeNull();
  });

  it('deleteQuestion: cuotas, cuota de un crédito o simple', () => {
    expect(deleteQuestion(base)).toBe('¿Borrar?');
    expect(deleteQuestion(inCard(1))).toBe('¿Borrar?');
    expect(deleteQuestion(inCard(3))).toBe('¿Borrar? Se borran las 3 cuotas');
    expect(deleteQuestion({ ...base, creditId: 'cr1' })).toBe('¿Borrar? La cuota vuelve a quedar sin pagar');
  });

  it('deletedMessage: con y sin cuotas, en su moneda', () => {
    const ars = formatMoney({ amountMinor: 1_200_00, currency: 'ARS' });
    const usd = formatMoney({ amountMinor: 1_200_00, currency: 'USD' });
    expect(deletedMessage(base, 'Súper')).toBe(`Borrado: ${ars} · Súper`);
    expect(deletedMessage({ ...inCard(3), currency: 'USD' }, 'Súper')).toBe(`Borrado: ${usd} en 3 cuotas · Súper`);
  });
});
