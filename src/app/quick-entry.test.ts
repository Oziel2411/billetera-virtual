import { describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, parseLocalDate } from '../domain';
import type { Account, AmountParseReason, Category, Transaction } from '../domain';
import {
  buildTransactionInput,
  orderAccounts,
  orderCategories,
  previewAmount,
  suggestAccountId,
} from './quick-entry';
import type { Draft } from './quick-entry';

const EFECTIVO = DEFAULT_ACCOUNTS[0] as Account;
const MP = DEFAULT_ACCOUNTS[1] as Account;
const BANCO = DEFAULT_ACCOUNTS[2] as Account;
const SUPER = DEFAULT_CATEGORIES[0] as Category;

function tx(n: number, accountId: string, date = '2026-12-01'): Transaction {
  return {
    id: `t${String(n).padStart(3, '0')}`,
    date: parseLocalDate(date),
    amountMinor: 100,
    currency: 'ARS',
    categoryId: SUPER.id,
    note: '',
    source: { kind: 'account', accountId },
  };
}

function day(n: number): string {
  return `2026-11-${String(n).padStart(2, '0')}`;
}

describe('previewAmount', () => {
  it('devuelve centavos o null, sin lanzar', () => {
    expect(previewAmount('')).toBeNull();
    expect(previewAmount('12,')).toBeNull();
    expect(previewAmount('0')).toBeNull();
    expect(previewAmount('12.5')).toBeNull();
    expect(previewAmount('1.500,50')).toBe(150050);
  });
});

describe('orderAccounts / orderCategories', () => {
  const extraAcc = (id: string, name: string, archived = false): Account => ({
    id,
    name,
    type: 'bank',
    currency: 'ARS',
    archived,
  });
  const extraCat = (id: string, name: string, kind: Category['kind'], archived = false): Category => ({
    id,
    name,
    icon: '⭐',
    kind,
    archived,
  });

  it('primero las por defecto en su orden, después las demás por nombre; sin archivadas', () => {
    const accounts = [
      extraAcc('z', 'Zeta'),
      BANCO,
      extraAcc('a', 'Alfa'),
      extraAcc('x', 'Archivada', true),
      EFECTIVO,
      MP,
    ];
    expect(orderAccounts(accounts).map((a) => a.name)).toEqual([
      'Efectivo',
      'Mercado Pago',
      'Banco',
      'Alfa',
      'Zeta',
    ]);
  });

  it('orderCategories filtra por kind y excluye archivadas', () => {
    const categories = [
      extraCat('z', 'Zeta', 'expense'),
      ...DEFAULT_CATEGORIES,
      extraCat('a', 'Alfa', 'expense'),
      extraCat('arch', 'Vieja', 'expense', true),
      extraCat('i', 'Beca', 'income'),
    ];
    const expense = orderCategories(categories, 'expense').map((c) => c.name);
    expect(expense.slice(0, 12)).toEqual(DEFAULT_CATEGORIES.slice(0, 12).map((c) => c.name));
    expect(expense.slice(12)).toEqual(['Alfa', 'Zeta']);
    const income = orderCategories(categories, 'income').map((c) => c.name);
    expect(income).toEqual(['Sueldo', 'Trabajos extra', 'Otros ingresos', 'Beca']);
  });
});

describe('suggestAccountId', () => {
  const accounts = DEFAULT_ACCOUNTS;

  it('sin movimientos devuelve Efectivo', () => {
    expect(suggestAccountId([], accounts)).toBe(EFECTIVO.id);
  });

  it('gana la más frecuente entre los últimos 20', () => {
    const txs = [tx(1, MP.id), tx(2, MP.id), tx(3, BANCO.id)];
    expect(suggestAccountId(txs, accounts)).toBe(MP.id);
  });

  it('el movimiento número 21 no cuenta', () => {
    // 20 recientes: 10 de Banco y 10 de Mercado Pago (fechas nuevas) y un 21.º de Banco más viejo.
    // Con ventana 20 hay empate y gana Mercado Pago por el orden; con 21, Banco ganaría 11 a 10.
    const txs: Transaction[] = [];
    for (let i = 0; i < 10; i += 1) txs.push(tx(i, BANCO.id, day(20)));
    for (let i = 10; i < 20; i += 1) txs.push(tx(i, MP.id, day(20)));
    txs.push(tx(20, BANCO.id, day(1)));
    expect(suggestAccountId(txs, accounts)).toBe(MP.id);
  });

  it('en un empate gana el orden de orderAccounts', () => {
    const txs = [tx(1, BANCO.id), tx(2, MP.id)];
    expect(suggestAccountId(txs, accounts)).toBe(MP.id);
  });

  it('ignora las cuentas archivadas', () => {
    const archivedMp = { ...MP, archived: true };
    const txs = [tx(1, MP.id), tx(2, MP.id), tx(3, BANCO.id)];
    expect(suggestAccountId(txs, [EFECTIVO, archivedMp, BANCO])).toBe(BANCO.id);
  });

  it('si los últimos 20 usan solo cuentas archivadas, devuelve la primera de orderAccounts', () => {
    const archivedMp = { ...MP, archived: true };
    expect(suggestAccountId([tx(1, MP.id)], [EFECTIVO, archivedMp, BANCO])).toBe(EFECTIVO.id);
  });

  it('si todas están archivadas, devuelve null', () => {
    const all = accounts.map((a) => ({ ...a, archived: true }));
    expect(suggestAccountId([tx(1, MP.id)], all)).toBeNull();
  });
});

describe('buildTransactionInput', () => {
  const base: Draft = {
    kind: 'expense',
    amountText: '1.500,50',
    categoryId: SUPER.id,
    accountId: MP.id,
    date: null,
    note: ' hola ',
  };
  const now = new Date('2026-12-10T02:30:00Z');

  it('cada AmountParseReason llega como reason', () => {
    const cases: Record<AmountParseReason, string> = {
      empty: '',
      'invalid-chars': 'abc',
      malformed: '12,',
      ambiguous: '12.5',
      'bad-grouping': '1.5000',
      'too-many-decimals': '1,555',
      'too-large': '99999999999999',
    };
    for (const [reason, amountText] of Object.entries(cases)) {
      const result = buildTransactionInput({ ...base, amountText }, DEFAULT_ACCOUNTS, now);
      expect(result).toEqual({ ok: false, error: { field: 'amount', reason } });
    }
  });

  it('"0" da zero', () => {
    expect(buildTransactionInput({ ...base, amountText: '0' }, DEFAULT_ACCOUNTS, now)).toEqual({
      ok: false,
      error: { field: 'amount', reason: 'zero' },
    });
  });

  it('falta de categoría, falta de cuenta y cuenta inexistente', () => {
    expect(buildTransactionInput({ ...base, categoryId: null }, DEFAULT_ACCOUNTS, now)).toEqual({
      ok: false,
      error: { field: 'category' },
    });
    expect(buildTransactionInput({ ...base, accountId: null }, DEFAULT_ACCOUNTS, now)).toEqual({
      ok: false,
      error: { field: 'account' },
    });
    expect(buildTransactionInput({ ...base, accountId: 'nope' }, DEFAULT_ACCOUNTS, now)).toEqual({
      ok: false,
      error: { field: 'account' },
    });
  });

  it('currency sale de la cuenta, la fecha null usa Buenos Aires y la nota va sin tocar', () => {
    const usd: Account = { ...MP, currency: 'USD' };
    const result = buildTransactionInput(base, [usd], now);
    expect(result).toEqual({
      ok: true,
      input: {
        date: '2026-12-09',
        amountMinor: 150050,
        currency: 'USD',
        categoryId: SUPER.id,
        accountId: MP.id,
        note: ' hola ',
      },
    });
  });

  it('con date elegida, la respeta', () => {
    const result = buildTransactionInput({ ...base, date: parseLocalDate('2026-11-05') }, DEFAULT_ACCOUNTS, now);
    expect(result.ok && result.input.date).toBe('2026-11-05');
  });
});
