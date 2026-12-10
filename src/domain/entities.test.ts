import { describe, expect, it } from 'vitest';
import {
  InvalidEntityError,
  ValidationError,
  monthOf,
  archiveAccount,
  archiveCategory,
  assertCanDeleteAccount,
  assertCanDeleteCategory,
  archiveCard,
  createCard,
  createAccount,
  createCategory,
  createTransaction,
  parseAccount,
  parseCategory,
  parseLocalDate,
  parseTransaction,
  renameAccount,
  renameCategory,
  transactionsOfMonth,
  updateTransaction,
} from './index';
import type { Account, Card, Category, Transaction, TransactionInput, ValidationCode } from './index';

const A1 = '11111111-1111-4111-8111-111111111111';
const A2 = '22222222-2222-4222-8222-222222222222';
const C1 = '33333333-3333-4333-8333-333333333333';
const C2 = '44444444-4444-4444-8444-444444444444';
const K1 = '66666666-6666-4666-8666-666666666666';
const T1 = '55555555-5555-4555-8555-555555555555';

const cash: Account = { id: A1, name: 'Efectivo', type: 'cash', currency: 'ARS', archived: false };
const dollars: Account = { id: A2, name: 'Dólares', type: 'cash', currency: 'USD', archived: false };
const food: Category = { id: C1, name: 'Comida', icon: '🍔', kind: 'expense', archived: false };
const pay: Category = { id: C2, name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
const card: Card = { id: K1, name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };
const ctx = { accounts: [cash, dollars], cards: [card], categories: [food, pay] };

const input: TransactionInput = {
  date: '2026-11-30',
  amountMinor: 150000,
  currency: 'ARS',
  categoryId: C1,
  source: { kind: 'account', accountId: A1 },
  note: '  almuerzo  ',
};

function codeOf(fn: () => unknown): ValidationCode | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.code;
    throw error;
  }
  return undefined;
}

describe('parsers', () => {
  it('parseAccount válido y preserva claves desconocidas', () => {
    const parsed = parseAccount({ ...cash, futuro: { x: 1 } });
    expect(parsed).toStrictEqual({ ...cash, futuro: { x: 1 } });
  });

  it('parseCategory y parseTransaction preservan claves desconocidas', () => {
    expect(parseCategory({ ...food, extra: 7 })).toStrictEqual({ ...food, extra: 7 });
    const tx = createTransaction(T1, input, ctx);
    const raw = { ...tx, installmentPlanId: 'x', source: { ...tx.source, cardId: 'y' } };
    expect(parseTransaction(raw)).toStrictEqual(raw);
  });

  it('campo faltante, tipo incorrecto o valor desconocido -> InvalidEntityError', () => {
    expect(() => parseAccount(null)).toThrow(InvalidEntityError);
    expect(() => parseAccount('x')).toThrow(InvalidEntityError);
    expect(() => parseAccount({ ...cash, name: undefined })).toThrow(InvalidEntityError);
    expect(() => parseAccount({ ...cash, archived: 'no' })).toThrow(InvalidEntityError);
    expect(() => parseAccount({ ...cash, currency: 'EUR' })).toThrow(InvalidEntityError);
    expect(() => parseAccount({ ...cash, type: 'crypto' })).toThrow(InvalidEntityError);
    expect(() => parseCategory({ ...food, kind: 'otro' })).toThrow(InvalidEntityError);
    const tx = createTransaction(T1, input, ctx);
    expect(() => parseTransaction({ ...tx, amountMinor: 1.5 })).toThrow(InvalidEntityError);
    expect(() => parseTransaction({ ...tx, amountMinor: 0 })).toThrow(InvalidEntityError);
    expect(() => parseTransaction({ ...tx, date: '2026-02-30' })).toThrow(InvalidEntityError);
    expect(() => parseTransaction({ ...tx, source: null })).toThrow(InvalidEntityError);
    expect(() => parseTransaction({ ...tx, source: { kind: 'card', accountId: A1 } })).toThrow(
      InvalidEntityError,
    );
    expect(() => parseTransaction({ ...tx, source: { kind: 'account', cardId: K1 } })).toThrow(
      InvalidEntityError,
    );
    expect(() => parseTransaction({ ...tx, source: { kind: 'cheque', accountId: A1 } })).toThrow(
      InvalidEntityError,
    );
    expect(() => parseTransaction({ ...tx, currency: 'EUR' })).toThrow(InvalidEntityError);
  });

  it('parseTransaction acepta kind card con cardId y preserva claves desconocidas', () => {
    const tx = createTransaction(T1, input, ctx);
    const raw = { ...tx, source: { kind: 'card', cardId: K1, extra: 1, installments: 3 } };
    expect(parseTransaction(raw)).toStrictEqual(raw);
  });

  it('el error es tipado y no incluye el dato', () => {
    try {
      parseAccount({ ...cash, name: 5 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidEntityError);
      if (error instanceof InvalidEntityError) {
        expect(error.entity).toBe('account');
        expect(error.field).toBe('name');
      }
    }
  });
});

describe('cuentas y categorías', () => {
  it('normaliza nombres y valida', () => {
    expect(createAccount(A1, { name: '  Café  ', type: 'cash', currency: 'ARS' }, []).name).toBe('Café');
    expect(codeOf(() => createAccount(A1, { name: '   ', type: 'cash', currency: 'ARS' }, []))).toBe('name-required');
    expect(codeOf(() => createAccount(A1, { name: 'x'.repeat(41), type: 'cash', currency: 'ARS' }, []))).toBe('name-too-long');
    expect(createAccount(A1, { name: '🧉'.repeat(40), type: 'cash', currency: 'ARS' }, []).name).toHaveLength(80);
  });

  it('nombres únicos entre no archivados (sin distinguir mayúsculas)', () => {
    expect(codeOf(() => createAccount(A2, { name: 'EFECTIVO', type: 'bank', currency: 'ARS' }, [cash]))).toBe('duplicate-name');
    const archived = archiveAccount(cash);
    expect(archived.archived).toBe(true);
    expect(createAccount(A2, { name: 'Efectivo', type: 'bank', currency: 'ARS' }, [archived]).name).toBe('Efectivo');
    expect(codeOf(() => renameAccount(dollars, 'efectivo', [cash, dollars]))).toBe('duplicate-name');
    expect(renameAccount(cash, 'Efectivo', [cash]).name).toBe('Efectivo');
  });

  it('categorías: único por nombre + kind; ícono validado; rename preserva kind', () => {
    const same = { name: 'comida', icon: '🍔', kind: 'expense' } as const;
    expect(codeOf(() => createCategory(C2, same, [food]))).toBe('duplicate-name');
    expect(createCategory(C2, { ...same, kind: 'income' }, [food]).kind).toBe('income');
    expect(codeOf(() => createCategory(C2, { ...same, icon: '' }, []))).toBe('invalid-icon');
    expect(codeOf(() => createCategory(C2, { ...same, icon: 'x'.repeat(17) }, []))).toBe('invalid-icon');
    const renamed = renameCategory(food, 'Almuerzos', [food]);
    expect(renamed).toStrictEqual({ ...food, name: 'Almuerzos' });
    expect(archiveCategory(food).archived).toBe(true);
  });

  it('borrar algo referenciado -> in-use', () => {
    const tx = createTransaction(T1, input, ctx);
    expect(codeOf(() => { assertCanDeleteAccount(A1, [tx]); })).toBe('in-use');
    expect(codeOf(() => { assertCanDeleteCategory(C1, [tx]); })).toBe('in-use');
    expect(codeOf(() => { assertCanDeleteAccount(A2, [tx]); })).toBeUndefined();
    expect(codeOf(() => { assertCanDeleteCategory(C2, [tx]); })).toBeUndefined();
  });
});

describe('validación de transacciones: cada code', () => {
  const create = (patch: Partial<TransactionInput>, c = ctx) => () =>
    createTransaction(T1, { ...input, ...patch }, c);

  it('caso feliz', () => {
    expect(createTransaction(T1, input, ctx)).toStrictEqual({
      id: T1,
      date: '2026-11-30',
      amountMinor: 150000,
      currency: 'ARS',
      categoryId: C1,
      note: 'almuerzo',
      source: { kind: 'account', accountId: A1 },
    });
  });

  it('invalid-amount', () => {
    for (const amountMinor of [0, -1, 1.5, NaN, 10_000_000_000_000]) {
      expect(codeOf(create({ amountMinor }))).toBe('invalid-amount');
    }
  });
  it('invalid-date', () => {
    expect(codeOf(create({ date: '2026-02-29' }))).toBe('invalid-date');
  });
  it('note-too-long', () => {
    expect(codeOf(create({ note: 'a'.repeat(201) }))).toBe('note-too-long');
    expect(codeOf(create({ note: '🧉'.repeat(200) }))).toBeUndefined();
  });
  it('unknown-account / unknown-category', () => {
    expect(codeOf(create({ source: { kind: 'account', accountId: A2.replace('2', '9') } }))).toBe('unknown-account');
    expect(codeOf(create({ categoryId: C1.replace('3', '9') }))).toBe('unknown-category');
  });
  it('archived-account / archived-category', () => {
    expect(codeOf(create({}, { ...ctx, accounts: [archiveAccount(cash), dollars] }))).toBe('archived-account');
    expect(codeOf(create({}, { ...ctx, categories: [archiveCategory(food), pay] }))).toBe('archived-category');
  });
  it('currency-mismatch', () => {
    expect(codeOf(create({ currency: 'USD' }))).toBe('currency-mismatch');
    expect(codeOf(create({ source: { kind: 'account', accountId: A2 } }))).toBe('currency-mismatch');
  });
});

describe('updateTransaction', () => {
  const prev = createTransaction(T1, input, ctx);

  it('conserva id y claves desconocidas', () => {
    const withExtra: Transaction = { ...prev, ...{ recurringRuleId: 'r' } };
    const next = updateTransaction(withExtra, { ...input, amountMinor: 200000 }, ctx);
    expect(next).toStrictEqual({ ...withExtra, amountMinor: 200000 });
  });

  it('un movimiento que referencia algo archivado se puede editar sin cambiar la referencia', () => {
    const archivedCtx = {
      accounts: [archiveAccount(cash), dollars],
      cards: [card],
      categories: [archiveCategory(food), pay],
    };
    expect(updateTransaction(prev, { ...input, note: 'otra' }, archivedCtx).note).toBe('otra');
    expect(codeOf(() => updateTransaction(prev, { ...input, categoryId: C2 }, { ...archivedCtx, categories: [food, archiveCategory(pay)] }))).toBe('archived-category');
    expect(codeOf(() => updateTransaction(createTransaction(T1, { ...input, source: { kind: 'account', accountId: A1 } }, ctx), { ...input, source: { kind: 'account', accountId: A2 }, currency: 'USD' }, { ...ctx, accounts: [cash, archiveAccount(dollars)] }))).toBe('archived-account');
  });
});

describe('transactionsOfMonth', () => {
  const mk = (id: string, date: string): Transaction =>
    createTransaction(id, { ...input, date }, ctx);
  it('filtra el mes y ordena por fecha desc con desempate estable por id', () => {
    const a = mk('00000000-0000-4000-8000-00000000000b', '2026-11-10');
    const b = mk('00000000-0000-4000-8000-00000000000a', '2026-11-10');
    const c = mk('00000000-0000-4000-8000-00000000000c', '2026-11-25');
    const d = mk('00000000-0000-4000-8000-00000000000d', '2026-10-31');
    const result = transactionsOfMonth([a, b, c, d], monthOf(parseLocalDate('2026-11-01')));
    expect(result.map((tx) => tx.id)).toStrictEqual([c.id, b.id, a.id]);
  });
});

describe('movimientos con tarjeta', () => {
  const cardInput: TransactionInput = { ...input, source: { kind: 'card', cardId: K1, installments: 1 } };

  it('caso feliz en ARS y en USD', () => {
    expect(createTransaction(T1, cardInput, ctx).source).toStrictEqual({ kind: 'card', cardId: K1, installments: 1 });
    expect(createTransaction(T1, { ...cardInput, currency: 'USD' }, ctx).currency).toBe('USD');
  });

  it('unknown-card y archived-card', () => {
    expect(codeOf(() => createTransaction(T1, cardInput, { ...ctx, cards: [] }))).toBe('unknown-card');
    expect(codeOf(() => createTransaction(T1, cardInput, { ...ctx, cards: [archiveCard(card)] }))).toBe('archived-card');
  });

  it('parseTransaction: sin installments vale 1; fuera de 1..72 o no entero falla', () => {
    const base = createTransaction(T1, cardInput, ctx);
    const raw = { ...base, source: { kind: 'card', cardId: K1 } };
    expect(parseTransaction(raw).source).toStrictEqual({ kind: 'card', cardId: K1, installments: 1 });
    for (const installments of [0, 73, 1.5, '3', null, -1]) {
      expect(() => parseTransaction({ ...base, source: { kind: 'card', cardId: K1, installments } })).toThrow(
        InvalidEntityError,
      );
    }
    expect(parseTransaction({ ...base, source: { kind: 'card', cardId: K1, installments: 72 } }).source).toStrictEqual({
      kind: 'card',
      cardId: K1,
      installments: 72,
    });
  });

  it('check: invalid-installments con 0, 73, no entero y monto menor a las cuotas', () => {
    const withCount = (installments: number, amountMinor = 100_000): TransactionInput => ({
      ...cardInput,
      amountMinor,
      source: { kind: 'card', cardId: K1, installments },
    });
    expect(codeOf(() => createTransaction(T1, withCount(0), ctx))).toBe('invalid-installments');
    expect(codeOf(() => createTransaction(T1, withCount(73), ctx))).toBe('invalid-installments');
    expect(codeOf(() => createTransaction(T1, withCount(1.5), ctx))).toBe('invalid-installments');
    expect(codeOf(() => createTransaction(T1, withCount(3, 2), ctx))).toBe('invalid-installments');
    expect(createTransaction(T1, withCount(3, 3), ctx).source).toStrictEqual({ kind: 'card', cardId: K1, installments: 3 });
    expect(createTransaction(T1, withCount(72), ctx).source).toStrictEqual({ kind: 'card', cardId: K1, installments: 72 });
  });

  it('updateTransaction pasa de 1 a 3 cuotas y conserva claves desconocidas', () => {
    const base = createTransaction(T1, cardInput, ctx);
    const prev: Transaction = { ...base, source: { ...base.source, ...{ extra: 1 } } };
    const next = updateTransaction(prev, { ...cardInput, source: { kind: 'card', cardId: K1, installments: 3 } }, ctx);
    expect(next.source).toStrictEqual({ kind: 'card', cardId: K1, extra: 1, installments: 3 });
  });

  it('con cuenta no hay cuotas', () => {
    expect(createTransaction(T1, input, ctx).source).toStrictEqual({ kind: 'account', accountId: A1 });
  });

  it('un movimiento de una tarjeta archivada se edita sin cambiar de tarjeta', () => {
    const prev = createTransaction(T1, cardInput, ctx);
    const archivedCtx = { ...ctx, cards: [archiveCard(card)] };
    expect(updateTransaction(prev, { ...cardInput, note: 'otra' }, archivedCtx).note).toBe('otra');
    const other = createCard('77777777-7777-4777-8777-777777777777', { name: 'Master', closingDay: 1, dueDay: 10 }, []);
    const archivedOther = archiveCard(other);
    expect(
      codeOf(() => updateTransaction(prev, { ...cardInput, source: { kind: 'card', cardId: other.id, installments: 1 } }, { ...ctx, cards: [card, archivedOther] })),
    ).toBe('archived-card');
  });

  it('updateTransaction conserva el kind y las claves desconocidas del source', () => {
    const base = createTransaction(T1, cardInput, ctx);
    // Clave desconocida en el source, como la dejaría una versión futura.
    const prev: Transaction = { ...base, source: { ...base.source, ...{ extra: 1 } } };
    const next = updateTransaction(prev, { ...cardInput, note: 'x' }, ctx);
    expect(next.source).toStrictEqual({ kind: 'card', cardId: K1, extra: 1, installments: 1 });
  });

  it('al cambiar de clase no arrastra el id anterior', () => {
    const onAccount = createTransaction(T1, input, ctx);
    const toCard = updateTransaction(onAccount, cardInput, ctx);
    expect(toCard.source).toStrictEqual({ kind: 'card', cardId: K1, installments: 1 });
    const back = updateTransaction(toCard, input, ctx);
    expect(back.source).toStrictEqual({ kind: 'account', accountId: A1 });
  });

  it('el in-use de una cuenta ignora las compras con tarjeta, y el de la tarjeta las de cuenta', () => {
    const onCard = createTransaction(T1, cardInput, ctx);
    const onAccount = createTransaction(T1, input, ctx);
    expect(() => { assertCanDeleteAccount(A1, [onCard]); }).not.toThrow();
    expect(codeOf(() => { assertCanDeleteAccount(A1, [onAccount]); })).toBe('in-use');
    expect(() => { assertCanDeleteAccount(K1, [onCard]); }).not.toThrow();
  });
});
