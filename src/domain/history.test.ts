import { describe, expect, it } from 'vitest';
import {
  amountSearchText,
  createSearch,
  filterTransactions,
  isFilterActive,
  matchesSearch,
  normalizeSearch,
  paidPeriodsOf,
  isYearMonth,
  parseLocalDate,
  searchAmountPrefix,
  searchHistory,
  sourceKeyOf,
} from './index';
import type { Card, CardPayment, HistorySearch, Transaction, TransactionSource, YearMonth } from './index';

function ym(text: string): YearMonth {
  if (!isYearMonth(text)) throw new Error('mes inválido');
  return text;
}

const VISA: Card = { id: 'k-visa', name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };

function tx(
  id: string,
  date: string,
  amountMinor: number,
  options: { note?: string; categoryId?: string; source?: TransactionSource } = {},
): Transaction {
  return {
    id,
    date: parseLocalDate(date),
    amountMinor,
    currency: 'ARS',
    categoryId: options.categoryId ?? 'c-super',
    note: options.note ?? '',
    source: options.source ?? { kind: 'account', accountId: 'a-efectivo' },
  };
}

function search(query: string): HistorySearch {
  const result = createSearch(query);
  if (result === null) throw new Error('búsqueda vacía');
  return result;
}

const card = (installments: number): TransactionSource => ({ kind: 'card', cardId: VISA.id, installments });

describe('normalizeSearch', () => {
  it('saca tildes, pasa a minúsculas y recorta', () => {
    expect(normalizeSearch('  Café CON Leche ')).toBe('cafe con leche');
    expect(normalizeSearch('PEÑA')).toBe('pena');
  });
});

describe('searchAmountPrefix', () => {
  it.each([
    ['15', '15'],
    ['1.500', '1500'],
    ['1500,5', '1500,5'],
    ['1500,', '1500,'],
    ['$ 1.500', '1500'],
    ['US$ 20', '20'],
    ['  $15  ', '15'],
  ])('%s -> %s', (query, expected) => {
    expect(searchAmountPrefix(query)).toBe(expected);
  });

  it.each(['comida', '1,2,3', '1500,505', '', '$', '15a'])('no es un monto: %s', (query) => {
    expect(searchAmountPrefix(query)).toBeNull();
  });
});

describe('amountSearchText', () => {
  it('siempre con 2 decimales y sin miles', () => {
    expect(amountSearchText(5)).toBe('0,05');
    expect(amountSearchText(150050)).toBe('1500,50');
    expect(amountSearchText(150000)).toBe('1500,00');
  });
});

describe('createSearch', () => {
  it('una búsqueda vacía o de espacios no es búsqueda', () => {
    expect(createSearch('')).toBeNull();
    expect(createSearch('   ')).toBeNull();
  });
});

describe('matchesSearch', () => {
  it('busca en la nota sin tildes ni mayúsculas', () => {
    const item = tx('1', '2026-12-01', 100, { note: 'Almuerzo en el Café' });
    expect(matchesSearch(item, search('cafe'))).toBe(true);
    expect(matchesSearch(item, search('ALMUERZO'))).toBe(true);
    expect(matchesSearch(item, search('cena'))).toBe(false);
  });

  it('busca por el comienzo del monto, con centavos incluidos', () => {
    const q = search('15');
    expect(matchesSearch(tx('1', '2026-12-01', 1500), q)).toBe(true); // $ 15,00
    expect(matchesSearch(tx('2', '2026-12-01', 150050), q)).toBe(true); // $ 1.500,50
    expect(matchesSearch(tx('3', '2026-12-01', 1520000), q)).toBe(true); // $ 15.200,00
    expect(matchesSearch(tx('4', '2026-12-01', 215000), q)).toBe(false); // $ 2.150,00
    expect(matchesSearch(tx('5', '2026-12-01', 150050), search('1500,5'))).toBe(true);
    expect(matchesSearch(tx('6', '2026-12-01', 150000), search('1500,5'))).toBe(false);
    expect(matchesSearch(tx('7', '2026-12-01', 150000), search('$ 1.500'))).toBe(true);
  });

  it('busca por el valor de una cuota (la primera se lleva el resto)', () => {
    const item = tx('1', '2026-12-01', 10_000_000, { source: card(3) }); // 33.333,34 y 33.333,33
    expect(matchesSearch(item, search('33333,34'))).toBe(true);
    expect(matchesSearch(item, search('33333,33'))).toBe(true);
    expect(matchesSearch(item, search('100000'))).toBe(true);
    expect(matchesSearch(item, search('33333,35'))).toBe(false);
  });

  it('un texto con caracteres raros se compara como texto', () => {
    const item = tx('1', '2026-12-01', 100, { note: 'promo 50% off' });
    expect(matchesSearch(item, search('50%'))).toBe(true);
    expect(matchesSearch(item, search('.*'))).toBe(false);
  });
});

describe('searchHistory', () => {
  const items = [
    tx('b', '2026-11-03', 100, { note: 'pan' }),
    tx('a', '2026-12-05', 100, { note: 'pan' }),
    tx('c', '2026-12-05', 100, { note: 'pan' }),
    tx('d', '2026-12-01', 100, { note: 'leche' }),
    tx('e', '2026-12-20', 100, { note: 'pan', source: card(3) }),
  ];

  it('ordena por fecha descendente y agrupa por mes y día', () => {
    const result = searchHistory(items, [VISA], search('pan'), 200);
    expect(result.total).toBe(4);
    expect(result.shown).toBe(4);
    expect(result.months.map((m) => m.month)).toEqual(['2026-12', '2026-11']);
    const december = result.months[0];
    expect(december?.days.map((d) => d.date)).toEqual(['2026-12-20', '2026-12-05']);
    expect(december?.days[1]?.rows.map((r) => r.transaction.id)).toEqual(['a', 'c']);
  });

  it('trae los cargos de las compras con tarjeta', () => {
    const result = searchHistory(items, [VISA], search('pan'), 200);
    const row = result.months[0]?.days[0]?.rows[0];
    expect(row?.charges).toHaveLength(3);
    expect(row?.thisMonth).toEqual([]);
  });

  it('corta en el límite y cuenta el total real', () => {
    const result = searchHistory(items, [VISA], search('pan'), 2);
    expect(result.total).toBe(4);
    expect(result.shown).toBe(2);
    expect(result.months[0]?.days.flatMap((d) => d.rows.map((r) => r.transaction.id))).toEqual(['e', 'a']);
  });

  it('sin coincidencias da vacío', () => {
    const result = searchHistory(items, [VISA], search('vino'), 200);
    expect(result).toEqual({ months: [], total: 0, shown: 0 });
  });
});

describe('filterTransactions', () => {
  const items = [
    tx('1', '2026-12-01', 100, { categoryId: 'c-super' }),
    tx('2', '2026-12-01', 100, { categoryId: 'c-resto', source: { kind: 'account', accountId: 'a-banco' } }),
    tx('3', '2026-12-01', 100, { categoryId: 'c-super', source: card(1) }),
  ];

  it('filtra por categoría, por cuenta y por tarjeta', () => {
    expect(filterTransactions(items, { categoryId: 'c-super', source: null }).map((t) => t.id)).toEqual(['1', '3']);
    expect(filterTransactions(items, { categoryId: null, source: 'account:a-banco' }).map((t) => t.id)).toEqual(['2']);
    expect(filterTransactions(items, { categoryId: null, source: 'card:k-visa' }).map((t) => t.id)).toEqual(['3']);
    expect(filterTransactions(items, { categoryId: 'c-resto', source: 'card:k-visa' })).toEqual([]);
  });

  it('sin filtro devuelve todo', () => {
    const filter = { categoryId: null, source: null };
    expect(isFilterActive(filter)).toBe(false);
    expect(filterTransactions(items, filter)).toHaveLength(3);
  });

  it('sourceKeyOf distingue cuentas y tarjetas', () => {
    expect(sourceKeyOf({ kind: 'account', accountId: 'x' })).toBe('account:x');
    expect(sourceKeyOf(card(6))).toBe('card:k-visa');
  });
});

describe('paidPeriodsOf', () => {
  const payment = (statement: string): CardPayment => ({
    id: `p-${statement}`,
    cardId: VISA.id,
    statement: ym(statement),
    date: parseLocalDate('2027-01-08'),
    debtCurrency: 'ARS',
    appliedMinor: 100,
  });

  it('una compra en 3 cuotas con un pago en el resumen de la segunda', () => {
    // Compra del 10/12: resúmenes dic, ene y feb.
    const item = tx('1', '2026-12-10', 300, { source: card(3) });
    expect(paidPeriodsOf(item, [VISA], [payment('2027-01')])).toEqual(['2027-01']);
    expect(paidPeriodsOf(item, [VISA], [payment('2027-03')])).toEqual([]);
  });

  it('con cuenta o tarjeta inexistente no hay resúmenes', () => {
    expect(paidPeriodsOf(tx('1', '2026-12-10', 300), [VISA], [payment('2026-12')])).toEqual([]);
    expect(paidPeriodsOf(tx('2', '2026-12-10', 300, { source: card(1) }), [], [payment('2026-12')])).toEqual([]);
  });
});
