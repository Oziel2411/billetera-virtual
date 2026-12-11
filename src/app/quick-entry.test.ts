import { describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, parseLocalDate } from '../domain';
import type { Account, AmountParseReason, Card, Category, Transaction, TransactionSource } from '../domain';
import {
  buildTransactionInput,
  draftFromTransaction,
  keepIdsOf,
  orderAccounts,
  orderCards,
  orderCategories,
  parseInstallments,
  previewAmount,
  previewInstallments,
  sourceForKind,
  suggestSource,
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

const VISA: Card = { id: 'k-visa', name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };
const AMEX: Card = { id: 'k-amex', name: 'Amex', closingDay: 10, dueDay: 20, archived: false, overrides: [] };
const acc = (id: string): TransactionSource => ({ kind: 'account', accountId: id });
const crd = (id: string): TransactionSource => ({ kind: 'card', cardId: id, installments: 1 });

function ctx(n: number, cardId: string, date = '2026-12-01'): Transaction {
  return { ...tx(n, 'x', date), source: { kind: 'card', cardId, installments: 1 } };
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

describe('suggestSource', () => {
  const cards: Card[] = [];
  const accounts = DEFAULT_ACCOUNTS;

  it('sin movimientos devuelve Efectivo', () => {
    expect(suggestSource([], accounts, cards)).toEqual(acc(EFECTIVO.id));
  });

  it('gana la más frecuente entre los últimos 20', () => {
    const txs = [tx(1, MP.id), tx(2, MP.id), tx(3, BANCO.id)];
    expect(suggestSource(txs, accounts, cards)).toEqual(acc(MP.id));
  });

  it('el movimiento número 21 no cuenta', () => {
    // 20 recientes: 10 de Banco y 10 de Mercado Pago (fechas nuevas) y un 21.º de Banco más viejo.
    // Con ventana 20 hay empate y gana Mercado Pago por el orden; con 21, Banco ganaría 11 a 10.
    const txs: Transaction[] = [];
    for (let i = 0; i < 10; i += 1) txs.push(tx(i, BANCO.id, day(20)));
    for (let i = 10; i < 20; i += 1) txs.push(tx(i, MP.id, day(20)));
    txs.push(tx(20, BANCO.id, day(1)));
    expect(suggestSource(txs, accounts, cards)).toEqual(acc(MP.id));
  });

  it('en un empate gana el orden de orderAccounts', () => {
    const txs = [tx(1, BANCO.id), tx(2, MP.id)];
    expect(suggestSource(txs, accounts, cards)).toEqual(acc(MP.id));
  });

  it('ignora las cuentas archivadas', () => {
    const archivedMp = { ...MP, archived: true };
    const txs = [tx(1, MP.id), tx(2, MP.id), tx(3, BANCO.id)];
    expect(suggestSource(txs, [EFECTIVO, archivedMp, BANCO], cards)).toEqual(acc(BANCO.id));
  });

  it('si los últimos 20 usan solo cuentas archivadas, devuelve la primera de orderAccounts', () => {
    const archivedMp = { ...MP, archived: true };
    expect(suggestSource([tx(1, MP.id)], [EFECTIVO, archivedMp, BANCO], cards)).toEqual(acc(EFECTIVO.id));
  });

  it('si todas están archivadas, devuelve null', () => {
    const all = accounts.map((a) => ({ ...a, archived: true }));
    expect(suggestSource([tx(1, MP.id)], all, cards)).toBeNull();
  });

  it('cuenta también las tarjetas y puede ganar una tarjeta', () => {
    const txs = [ctx(1, VISA.id), ctx(2, VISA.id), tx(3, MP.id)];
    expect(suggestSource(txs, accounts, [VISA])).toEqual(crd(VISA.id));
  });

  it('empate entre cuenta y tarjeta: gana la cuenta; entre tarjetas, el orden por nombre', () => {
    expect(suggestSource([ctx(1, VISA.id), tx(2, MP.id)], accounts, [VISA])).toEqual(acc(MP.id));
    expect(suggestSource([ctx(1, VISA.id), ctx(2, AMEX.id)], accounts, [VISA, AMEX])).toEqual(crd(AMEX.id));
  });

  it('ignora las tarjetas archivadas y las que ya no existen', () => {
    const archived = { ...VISA, archived: true };
    expect(suggestSource([ctx(1, VISA.id), ctx(2, VISA.id)], accounts, [archived])).toEqual(acc(EFECTIVO.id));
    expect(suggestSource([ctx(1, 'borrada')], accounts, [VISA])).toEqual(acc(EFECTIVO.id));
  });

  it('orderCards: por nombre y sin archivadas', () => {
    expect(orderCards([VISA, { ...AMEX, archived: true }, { ...VISA, id: 'z', name: 'Cabal' }]).map((c) => c.name)).toEqual(['Cabal', 'Visa']);
  });
});

describe('sourceForKind', () => {
  it('un ingreso con tarjeta pasa a la cuenta sugerida', () => {
    const txs = [tx(1, MP.id), tx(2, MP.id)];
    expect(sourceForKind('income', crd(VISA.id), txs, DEFAULT_ACCOUNTS)).toEqual(acc(MP.id));
    expect(sourceForKind('income', null, [], DEFAULT_ACCOUNTS)).toEqual(acc(EFECTIVO.id));
  });

  it('un ingreso con cuenta la mantiene', () => {
    expect(sourceForKind('income', acc(BANCO.id), [], DEFAULT_ACCOUNTS)).toEqual(acc(BANCO.id));
  });

  it('un gasto con tarjeta la mantiene', () => {
    expect(sourceForKind('expense', crd(VISA.id), [], DEFAULT_ACCOUNTS)).toEqual(crd(VISA.id));
  });
});

describe('buildTransactionInput', () => {
  const base: Draft = {
    kind: 'expense',
    amountText: '1.500,50',
    categoryId: SUPER.id,
    source: acc(MP.id),
    currency: 'ARS',
    installmentsText: '1',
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
      const result = buildTransactionInput({ ...base, amountText }, DEFAULT_ACCOUNTS, [VISA], now);
      expect(result).toEqual({ ok: false, error: { field: 'amount', reason } });
    }
  });

  it('"0" da zero', () => {
    expect(buildTransactionInput({ ...base, amountText: '0' }, DEFAULT_ACCOUNTS, [VISA], now)).toEqual({
      ok: false,
      error: { field: 'amount', reason: 'zero' },
    });
  });

  it('falta de categoría, falta de medio de pago y medio inexistente', () => {
    expect(buildTransactionInput({ ...base, categoryId: null }, DEFAULT_ACCOUNTS, [VISA], now)).toEqual({
      ok: false,
      error: { field: 'category' },
    });
    expect(buildTransactionInput({ ...base, source: null }, DEFAULT_ACCOUNTS, [VISA], now)).toEqual({
      ok: false,
      error: { field: 'source' },
    });
    expect(buildTransactionInput({ ...base, source: acc('nope') }, DEFAULT_ACCOUNTS, [VISA], now)).toEqual({
      ok: false,
      error: { field: 'source' },
    });
  });

  it('con cuenta la moneda sale de la cuenta (no del borrador), la fecha null usa Buenos Aires y la nota va sin tocar', () => {
    const usd: Account = { ...MP, currency: 'USD' };
    const result = buildTransactionInput({ ...base, currency: 'ARS' }, [usd], [VISA], now);
    expect(result).toEqual({
      ok: true,
      input: {
        date: '2026-12-09',
        amountMinor: 150050,
        currency: 'USD',
        categoryId: SUPER.id,
        source: acc(MP.id),
        note: ' hola ',
      },
    });
  });

  it('con tarjeta lleva installments; con cuenta se ignoran las cuotas', () => {
    const three = buildTransactionInput({ ...base, source: crd(VISA.id), installmentsText: ' 3 ' }, DEFAULT_ACCOUNTS, [VISA], now);
    expect(three.ok && three.input.source).toEqual({ kind: 'card', cardId: VISA.id, installments: 3 });
    const one = buildTransactionInput({ ...base, source: crd(VISA.id) }, DEFAULT_ACCOUNTS, [VISA], now);
    expect(one.ok && one.input.source).toEqual({ kind: 'card', cardId: VISA.id, installments: 1 });
    const account = buildTransactionInput({ ...base, installmentsText: 'abc' }, DEFAULT_ACCOUNTS, [VISA], now);
    expect(account.ok && account.input.source).toEqual(acc(MP.id));
  });

  it('cuotas inválidas dan field installments, después del monto y antes de la categoría', () => {
    for (const installmentsText of ['', '0', '73', 'abc', '1,5', '-2']) {
      const draft = { ...base, source: crd(VISA.id), installmentsText };
      expect(buildTransactionInput(draft, DEFAULT_ACCOUNTS, [VISA], now)).toEqual({
        ok: false,
        error: { field: 'installments' },
      });
      expect(buildTransactionInput({ ...draft, categoryId: null }, DEFAULT_ACCOUNTS, [VISA], now)).toEqual({
        ok: false,
        error: { field: 'installments' },
      });
      expect(buildTransactionInput({ ...draft, amountText: '' }, DEFAULT_ACCOUNTS, [VISA], now)).toEqual({
        ok: false,
        error: { field: 'amount', reason: 'empty' },
      });
    }
  });

  it('con tarjeta usa la moneda del borrador', () => {
    const ars = buildTransactionInput({ ...base, source: crd(VISA.id) }, DEFAULT_ACCOUNTS, [VISA], now);
    expect(ars.ok && ars.input.currency).toBe('ARS');
    expect(ars.ok && ars.input.source).toEqual(crd(VISA.id));
    const usd = buildTransactionInput({ ...base, source: crd(VISA.id), currency: 'USD' }, DEFAULT_ACCOUNTS, [VISA], now);
    expect(usd.ok && usd.input.currency).toBe('USD');
  });

  it('tarjeta inexistente: error source', () => {
    expect(buildTransactionInput({ ...base, source: crd('nope') }, DEFAULT_ACCOUNTS, [VISA], now)).toEqual({
      ok: false,
      error: { field: 'source' },
    });
  });

  it('con date elegida, la respeta', () => {
    const result = buildTransactionInput({ ...base, date: parseLocalDate('2026-11-05') }, DEFAULT_ACCOUNTS, [VISA], now);
    expect(result.ok && result.input.date).toBe('2026-11-05');
  });
});

describe('parseInstallments y previewInstallments', () => {
  it('parseInstallments acepta enteros de 1 a 72', () => {
    expect(parseInstallments('1')).toBe(1);
    expect(parseInstallments(' 12 ')).toBe(12);
    expect(parseInstallments('72')).toBe(72);
    for (const text of ['', '0', '73', 'abc', '1,5', '1.5', '-1', '007x']) {
      expect(parseInstallments(text)).toBeNull();
    }
  });

  it('previewInstallments reparte con resto, con 1 pago y sin lanzar con texto inválido', () => {
    expect(previewInstallments('100.000,00', '3')).toEqual([3333334, 3333333, 3333333]);
    expect(previewInstallments('900,00', '3')).toEqual([30000, 30000, 30000]);
    expect(previewInstallments('900,00', '1')).toEqual([90000]);
    expect(previewInstallments('abc', '3')).toBeNull();
    expect(previewInstallments('900,00', '0')).toBeNull();
    expect(previewInstallments('900,00', 'x')).toBeNull();
    expect(previewInstallments('', '')).toBeNull();
  });
});

describe('draftFromTransaction', () => {
  const SUELDO = DEFAULT_CATEGORIES.find((category) => category.kind === 'income') as Category;
  const NOW = new Date('2026-12-11T15:00:00Z');
  const ACCOUNTS = [...DEFAULT_ACCOUNTS];
  const CATEGORIES = [...DEFAULT_CATEGORIES];

  function roundTrip(item: Transaction): void {
    const draft = draftFromTransaction(item, ACCOUNTS, [VISA], CATEGORIES);
    const result = buildTransactionInput(draft, ACCOUNTS, [VISA], NOW);
    expect(result).toEqual({
      ok: true,
      input: {
        date: item.date,
        amountMinor: item.amountMinor,
        currency: item.currency,
        categoryId: item.categoryId,
        source: item.source,
        note: item.note,
      },
    });
  }

  it('un gasto con cuenta', () => {
    const item: Transaction = { ...tx(1, EFECTIVO.id, '2026-11-20'), amountMinor: 123456, note: 'pan' };
    expect(draftFromTransaction(item, ACCOUNTS, [VISA], CATEGORIES)).toEqual({
      kind: 'expense',
      amountText: '1234,56',
      categoryId: SUPER.id,
      source: acc(EFECTIVO.id),
      currency: 'ARS',
      installmentsText: '1',
      date: '2026-11-20',
      note: 'pan',
    });
    roundTrip(item);
  });

  it('un gasto con tarjeta en 6 cuotas en dólares', () => {
    const item: Transaction = {
      ...ctx(2, VISA.id, '2026-12-05'),
      amountMinor: 60000,
      currency: 'USD',
      source: { kind: 'card', cardId: VISA.id, installments: 6 },
    };
    const draft = draftFromTransaction(item, ACCOUNTS, [VISA], CATEGORIES);
    expect(draft.installmentsText).toBe('6');
    expect(draft.currency).toBe('USD');
    expect(draft.amountText).toBe('600');
    roundTrip(item);
  });

  it('un ingreso', () => {
    const item: Transaction = { ...tx(3, BANCO.id), categoryId: SUELDO.id, amountMinor: 5 };
    const draft = draftFromTransaction(item, ACCOUNTS, [VISA], CATEGORIES);
    expect(draft.kind).toBe('income');
    expect(draft.amountText).toBe('0,05');
    roundTrip(item);
  });

  it('una categoría inexistente arranca como gasto y sin categoría', () => {
    const draft = draftFromTransaction({ ...tx(4, MP.id), categoryId: 'no-existe' }, ACCOUNTS, [VISA], CATEGORIES);
    expect(draft.kind).toBe('expense');
    expect(draft.categoryId).toBeNull();
  });

  it('un medio inexistente arranca sin medio', () => {
    expect(draftFromTransaction(tx(5, 'no-existe'), ACCOUNTS, [VISA], CATEGORIES).source).toBeNull();
    expect(draftFromTransaction(ctx(6, 'k-no-existe'), ACCOUNTS, [VISA], CATEGORIES).source).toBeNull();
  });
});

describe('keepId en las listas', () => {
  it('conserva lo archivado que ya usa el movimiento, y nada más', () => {
    const archivedAccount: Account = { ...MP, archived: true };
    const accounts = [EFECTIVO, archivedAccount, BANCO];
    expect(orderAccounts(accounts).map((a) => a.id)).not.toContain(MP.id);
    expect(orderAccounts(accounts, MP.id).map((a) => a.id)).toContain(MP.id);
    expect(orderAccounts(accounts, EFECTIVO.id).map((a) => a.id)).not.toContain(MP.id);

    const archivedCard: Card = { ...AMEX, archived: true };
    expect(orderCards([VISA, archivedCard]).map((c) => c.id)).toEqual([VISA.id]);
    expect(orderCards([VISA, archivedCard], AMEX.id).map((c) => c.id)).toEqual([AMEX.id, VISA.id]);

    const archivedCategory: Category = { ...SUPER, archived: true };
    const categories = [archivedCategory, ...DEFAULT_CATEGORIES.slice(1)];
    expect(orderCategories(categories, 'expense').map((c) => c.id)).not.toContain(SUPER.id);
    expect(orderCategories(categories, 'expense', SUPER.id).map((c) => c.id)).toContain(SUPER.id);
    expect(orderCategories(categories, 'income', SUPER.id).map((c) => c.id)).not.toContain(SUPER.id);
  });

  it('keepIdsOf toma la categoría y el medio del movimiento', () => {
    expect(keepIdsOf(null)).toEqual({ categoryId: null, accountId: null, cardId: null });
    expect(keepIdsOf(tx(1, MP.id))).toEqual({ categoryId: SUPER.id, accountId: MP.id, cardId: null });
    expect(keepIdsOf(ctx(2, VISA.id))).toEqual({ categoryId: SUPER.id, accountId: null, cardId: VISA.id });
  });
});
