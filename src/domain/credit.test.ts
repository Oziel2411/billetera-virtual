// Créditos (docs/PLAN-F11.md §2). Datos inventados: ids que empiezan con 9, montos redondos, "hoy" fijo.
import { describe, expect, it } from 'vitest';
import {
  InvalidEntityError,
  MP_ACCOUNT_ID,
  ValidationError,
  assertCanDeleteCategory,
  assertCanDeleteCredit,
  createCredit,
  creditLabel,
  creditStatus,
  creditsMatchingPurchase,
  defaultPaymentAccount,
  editCredit,
  editInstallment,
  expensesLikePurchase,
  financialCost,
  linkCandidates,
  linkInstallment,
  markInstallmentPaid,
  paidSaving,
  parseCredit,
  parseImportRow,
  parseLocalDate,
  parseTransaction,
  payInstallments,
  repairCreditLinks,
  scheduleFrom,
  todayIn,
  unpayInstallment,
  unpayTransaction,
} from './index';
import type { Account, Category, Credit, CreditInput, Transaction, TransactionContext } from './index';

const TODAY = todayIn(new Date('2026-12-21T15:00:00Z'));

const HOGAR: Category = { id: '99999999-0000-4000-8000-000000000001', name: 'Hogar', icon: '🏠', kind: 'expense', archived: false };
const OCIO: Category = { id: '99999999-0000-4000-8000-000000000002', name: 'Salidas', icon: '🎉', kind: 'expense', archived: false };
const VIEJA: Category = { id: '99999999-0000-4000-8000-000000000003', name: 'Vieja', icon: '📦', kind: 'expense', archived: true };
const SUELDO: Category = { id: '99999999-0000-4000-8000-000000000004', name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
const CATEGORIES = [HOGAR, OCIO, VIEJA, SUELDO];

const MP: Account = { id: MP_ACCOUNT_ID ?? 'mp', name: 'Mercado Pago', type: 'wallet', currency: 'ARS', archived: false };
const EFECTIVO: Account = { id: '99999999-0000-4000-8000-000000000011', name: 'Efectivo', type: 'cash', currency: 'ARS', archived: false };
const DOLARES: Account = { id: '99999999-0000-4000-8000-000000000012', name: 'Dólares', type: 'cash', currency: 'USD', archived: false };
const ACCOUNTS = [EFECTIVO, MP, DOLARES];
const CTX: TransactionContext = { accounts: ACCOUNTS, cards: [], categories: CATEGORIES };

const ID = '99999999-0000-4000-8000-000000000100';

/** La heladera del §2: $ 600.000 de contado, 12 cuotas de $ 58.000, la primera el 15/01/2027. */
const SIN_CONTADO: CreditInput = {
  provider: 'Mercado Crédito',
  description: 'Heladera',
  categoryId: HOGAR.id,
  currency: 'ARS',
  purchaseDate: '2026-12-15',
  count: 12,
  amount: { kind: 'installment', amountMinor: 5_800_000 },
  firstDue: '2027-01-15',
};
const HELADERA: CreditInput = { ...SIN_CONTADO, cashPriceMinor: 60_000_000 };
const d = parseLocalDate;

function heladera(): Credit {
  return createCredit(ID, HELADERA, CATEGORIES, TODAY);
}

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.code;
    throw error;
  }
  throw new Error('no lanzó');
}

function pay(credit: Credit, numbers: number[], extra: { date?: string; chargedMinor?: number; txId?: string } = {}) {
  return payInstallments(
    credit,
    numbers,
    { date: extra.date ?? '2027-01-14', accountId: MP.id, ...(extra.chargedMinor === undefined ? {} : { chargedMinor: extra.chargedMinor }) },
    extra.txId ?? '99999999-0000-4000-8000-000000000200',
    CTX,
  );
}

function expense(id: string, date: string, amountMinor: number, extra: Partial<Transaction> = {}): Transaction {
  return { id, date: d(date), amountMinor, currency: 'ARS', categoryId: HOGAR.id, note: '', source: { kind: 'account', accountId: MP.id }, ...extra };
}

describe('crear un crédito', () => {
  it('ejemplo 1: el cronograma, el total y el costo financiero', () => {
    const credit = heladera();
    expect(credit.installments).toHaveLength(12);
    expect(credit.installments[0]).toStrictEqual({ number: 1, due: '2027-01-15', amountMinor: 5_800_000 });
    expect(credit.installments[11]?.due).toBe('2027-12-15');
    const status = creditStatus(credit, TODAY);
    expect(status).toMatchObject({ totalMinor: 69_600_000, remainingMinor: 69_600_000, paidCount: 0, pendingCount: 12 });
    expect(financialCost(credit)).toStrictEqual({ costMinor: 9_600_000, percent: 16 });
  });

  it('1 cuota: alcanza con monto, categoría y fecha; sin descripción se llama como la categoría', () => {
    const credit = createCredit(
      ID,
      { ...SIN_CONTADO, description: '  ', count: 1, amount: { kind: 'installment', amountMinor: 300_000 }, firstDue: '2027-01-10' },
      CATEGORIES,
      TODAY,
    );
    expect(credit.installments).toStrictEqual([{ number: 1, due: '2027-01-10', amountMinor: 300_000 }]);
    expect(credit.description).toBe('');
    expect(creditLabel(credit, CATEGORIES)).toBe('Hogar');
    expect(financialCost(credit)).toBeNull();
    expect(Object.hasOwn(credit, 'cashPriceMinor')).toBe(false);
  });

  it('con el total, el resto va a la primera cuota', () => {
    const credit = createCredit(ID, { ...HELADERA, count: 3, amount: { kind: 'total', amountMinor: 1_000_000 } }, CATEGORIES, TODAY);
    expect(credit.installments.map((item) => item.amountMinor)).toStrictEqual([333_334, 333_333, 333_333]);
  });

  it('caso borde 1: el 31 se ajusta en febrero y vuelve en marzo', () => {
    expect(scheduleFrom(d('2027-01-31'), 3)).toStrictEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    expect(scheduleFrom(d('2028-01-31'), 2)).toStrictEqual(['2028-01-31', '2028-02-29']);
    expect(scheduleFrom(d('2100-12-10'), 2)).toBeNull();
  });

  it('cada error con su código', () => {
    expect(code(() => createCredit(ID, { ...HELADERA, categoryId: SUELDO.id }, CATEGORIES, TODAY))).toBe('invalid-credit');
    expect(code(() => createCredit(ID, { ...HELADERA, categoryId: 'no-existe' }, CATEGORIES, TODAY))).toBe('invalid-credit');
    expect(code(() => createCredit(ID, { ...HELADERA, categoryId: VIEJA.id }, CATEGORIES, TODAY))).toBe('archived-category');
    expect(code(() => createCredit(ID, { ...HELADERA, firstDue: '' }, CATEGORIES, TODAY))).toBe('invalid-date');
    expect(code(() => createCredit(ID, { ...HELADERA, firstDue: '2026-12-14' }, CATEGORIES, TODAY))).toBe('invalid-credit');
    expect(code(() => createCredit(ID, { ...HELADERA, purchaseDate: '2016-11-30' }, CATEGORIES, TODAY))).toBe('invalid-credit');
    expect(code(() => createCredit(ID, { ...HELADERA, count: 0 }, CATEGORIES, TODAY))).toBe('invalid-installments');
    expect(code(() => createCredit(ID, { ...HELADERA, count: 73 }, CATEGORIES, TODAY))).toBe('invalid-installments');
    expect(code(() => createCredit(ID, { ...HELADERA, amount: { kind: 'installment', amountMinor: 0 } }, CATEGORIES, TODAY))).toBe('invalid-amount');
    expect(code(() => createCredit(ID, { ...HELADERA, count: 3, amount: { kind: 'total', amountMinor: 2 } }, CATEGORIES, TODAY))).toBe('invalid-amount');
    expect(code(() => createCredit(ID, { ...HELADERA, cashPriceMinor: 0 }, CATEGORIES, TODAY))).toBe('invalid-amount');
    expect(code(() => createCredit(ID, { ...HELADERA, provider: ' ' }, CATEGORIES, TODAY))).toBe('name-required');
    expect(code(() => createCredit(ID, { ...HELADERA, description: 'x'.repeat(201) }, CATEGORIES, TODAY))).toBe('note-too-long');
  });

  it('caso borde 6: un total que pasa de MAX_AMOUNT_MINOR no se acepta', () => {
    const huge = { kind: 'installment' as const, amountMinor: 9_000_000_000_000 };
    expect(code(() => createCredit(ID, { ...HELADERA, count: 2, amount: huge }, CATEGORIES, TODAY))).toBe('invalid-amount');
  });
});

describe('corregir', () => {
  it('ejemplo 3: la fecha de una cuota se corrige', () => {
    const credit = editInstallment(heladera(), 3, { due: '2027-03-16', amountMinor: 5_800_000 });
    expect(credit.installments[2]?.due).toBe('2027-03-16');
  });

  it('caso borde 2: una fecha que pasa a la vecina, o antes de la compra, da invalid-credit', () => {
    expect(code(() => editInstallment(heladera(), 3, { due: '2027-04-15', amountMinor: 1 }))).toBe('invalid-credit');
    expect(code(() => editInstallment(heladera(), 3, { due: '2027-02-15', amountMinor: 1 }))).toBe('invalid-credit');
    expect(code(() => editInstallment(heladera(), 1, { due: '2026-12-14', amountMinor: 1 }))).toBe('invalid-credit');
    expect(code(() => editInstallment(heladera(), 13, { due: '2028-01-15', amountMinor: 1 }))).toBe('not-found');
  });

  it('caso borde 3: corregir una cuota pagada da installment-paid', () => {
    const { credit } = pay(heladera(), [1]);
    expect(code(() => editInstallment(credit, 1, { due: '2027-01-16', amountMinor: 1 }))).toBe('installment-paid');
  });

  it('editar los datos no toca el cronograma; cambiar a una categoría archivada no se puede, quedarse en ella sí', () => {
    const credit = heladera();
    const edited = editCredit(credit, { provider: 'Otra billetera', description: 'Heladera nueva', categoryId: OCIO.id, cashPriceMinor: null }, CATEGORIES);
    expect(edited).toMatchObject({ provider: 'Otra billetera', description: 'Heladera nueva', categoryId: OCIO.id });
    expect(Object.hasOwn(edited, 'cashPriceMinor')).toBe(false);
    expect(edited.installments).toStrictEqual(credit.installments);
    expect(code(() => editCredit(credit, { ...edited, categoryId: VIEJA.id, cashPriceMinor: null }, CATEGORIES))).toBe('archived-category');
    const inOld: Credit = { ...credit, categoryId: VIEJA.id };
    expect(editCredit(inOld, { provider: 'MP', description: '', categoryId: VIEJA.id, cashPriceMinor: 1 }, CATEGORIES).cashPriceMinor).toBe(1);
  });
});

describe('pagar', () => {
  it('ejemplo 2: pagar una cuota crea un gasto con la marca del crédito y recuerda la cuenta', () => {
    const { credit, transaction } = pay(heladera(), [1]);
    expect(transaction).toStrictEqual({
      id: '99999999-0000-4000-8000-000000000200',
      date: '2027-01-14',
      amountMinor: 5_800_000,
      currency: 'ARS',
      categoryId: HOGAR.id,
      note: 'Cuota 1 de 12 · Heladera',
      source: { kind: 'account', accountId: MP.id },
      creditId: ID,
      creditInstallment: 1,
    });
    expect(credit.installments[0]?.payment).toStrictEqual({ kind: 'transaction', date: '2027-01-14', transactionId: transaction.id });
    expect(credit.lastAccountId).toBe(MP.id);
    expect(creditStatus(credit, TODAY)).toMatchObject({ paidCount: 1, pendingCount: 11, remainingMinor: 63_800_000 });
  });

  it('ejemplo 6: cancelar 7 cuotas con "Me cobraron menos" crea un solo gasto y muestra el ahorro', () => {
    let credit = heladera();
    for (const number of [1, 2, 3, 4, 5]) credit = pay(credit, [number], { txId: `99999999-0000-4000-8000-00000000030${String(number)}` }).credit;
    const paid = pay(credit, [12, 6, 7, 8, 9, 10, 11], { date: '2027-06-10', chargedMinor: 37_000_000 });
    expect(paid.transaction.amountMinor).toBe(37_000_000);
    expect(paid.transaction.note).toBe('Cuotas 6 a 12 de 12 · Heladera');
    expect(paid.transaction.creditInstallment).toBe(6);
    expect(creditStatus(paid.credit, TODAY).pendingCount).toBe(0);
    expect(paidSaving(paid.credit, paid.transaction.id, [paid.transaction])).toBe(3_600_000);
  });

  it('"Me cobraron menos": $ 0, igual a lo anotado o mayor dan invalid-amount', () => {
    for (const chargedMinor of [0, 5_800_000, 5_800_001, 1.5]) {
      expect(code(() => pay(heladera(), [1], { chargedMinor }))).toBe('invalid-amount');
    }
    expect(paidSaving(heladera(), 'x', [])).toBeNull();
  });

  it('un grupo tiene que ser consecutivo y sin pagar', () => {
    expect(code(() => pay(heladera(), [1, 3]))).toBe('invalid-credit');
    expect(code(() => pay(heladera(), []))).toBe('invalid-credit');
    const { credit } = pay(heladera(), [1]);
    expect(code(() => pay(credit, [1, 2]))).toBe('installment-paid');
  });

  it('la cuenta tiene que existir, estar activa y ser de la moneda', () => {
    const base = heladera();
    const tx = '99999999-0000-4000-8000-000000000201';
    expect(code(() => payInstallments(base, [1], { date: '2027-01-14', accountId: DOLARES.id }, tx, CTX))).toBe('currency-mismatch');
    expect(code(() => payInstallments(base, [1], { date: '2027-01-14', accountId: 'no' }, tx, CTX))).toBe('unknown-account');
    expect(code(() => payInstallments(base, [1], { date: '', accountId: MP.id }, tx, CTX))).toBe('invalid-date');
  });

  it('con la categoría del crédito archivada después, igual se puede pagar', () => {
    const credit: Credit = { ...heladera(), categoryId: VIEJA.id };
    expect(pay(credit, [1]).transaction.categoryId).toBe(VIEJA.id);
  });

  it('"Marcar sin movimiento" no crea nada y se deshace', () => {
    const credit = markInstallmentPaid(heladera(), 2, '2027-02-15');
    expect(credit.installments[1]?.payment).toStrictEqual({ kind: 'none', date: '2027-02-15' });
    const undone = unpayInstallment(credit, 2);
    expect(undone.transaction).toBeNull();
    expect(undone.credit.installments[1]).toStrictEqual({ number: 2, due: '2027-02-15', amountMinor: 5_800_000 });
  });
});

describe('vincular y deshacer', () => {
  it('ejemplo 5 y caso borde 4: "Ya está cargado" sugiere y vincula solo gastos posibles', () => {
    const near = expense('99999999-0000-4000-8000-000000000401', '2027-01-13', 5_800_000);
    const far = expense('99999999-0000-4000-8000-000000000402', '2027-01-19', 5_800_000);
    const other = expense('99999999-0000-4000-8000-000000000403', '2027-01-15', 5_700_000);
    const usd = expense('99999999-0000-4000-8000-000000000404', '2027-01-15', 5_800_000, { currency: 'USD' });
    const income = expense('99999999-0000-4000-8000-000000000405', '2027-01-15', 5_800_000, { categoryId: SUELDO.id });
    const taken = expense('99999999-0000-4000-8000-000000000406', '2027-01-16', 5_800_000, { creditId: 'otro', creditInstallment: 1 });
    const exact = expense('99999999-0000-4000-8000-000000000407', '2027-01-15', 5_800_000);
    const all = [near, far, other, usd, income, taken, exact];
    expect(linkCandidates(heladera(), 1, all, CATEGORIES).map((tx) => tx.id)).toStrictEqual([exact.id, near.id]);

    const linked = linkInstallment(heladera(), 1, near, CATEGORIES);
    expect(linked.transaction).toMatchObject({ id: near.id, creditId: ID, creditInstallment: 1 });
    expect(linked.credit.installments[0]?.payment).toStrictEqual({ kind: 'transaction', date: near.date, transactionId: near.id, linked: true });
    expect(linkCandidates(linked.credit, 1, all, CATEGORIES)).toStrictEqual([]);
    for (const bad of [usd, income, taken]) expect(code(() => linkInstallment(heladera(), 1, bad, CATEGORIES))).toBe('invalid-credit');
    expect(code(() => linkInstallment(linked.credit, 1, exact, CATEGORIES))).toBe('installment-paid');

    const undone = unpayInstallment(linked.credit, 1);
    expect(undone.transaction).toStrictEqual({ id: near.id, linked: true });
    expect(undone.credit.installments[0]?.payment).toBeUndefined();
  });

  it('ejemplo 8 y caso borde 5: borrar el gasto de un grupo desmarca todas sus cuotas', () => {
    const paid = pay(heladera(), [4, 5, 6]);
    const back = unpayTransaction(paid.credit, paid.transaction.id);
    expect(back.installments.every((item) => item.payment === undefined)).toBe(true);
    expect(unpayTransaction(back, paid.transaction.id)).toBe(back);
    const viaInstallment = unpayInstallment(paid.credit, 5);
    expect(viaInstallment.transaction).toStrictEqual({ id: paid.transaction.id, linked: false });
    expect(code(() => unpayInstallment(heladera(), 1))).toBe('not-found');
  });

  it('borrar un crédito con pagos con gasto da credit-has-payments; sin movimiento, se puede', () => {
    expect(() => { assertCanDeleteCredit(heladera()); }).not.toThrow();
    expect(() => { assertCanDeleteCredit(markInstallmentPaid(heladera(), 1, '2027-01-15')); }).not.toThrow();
    expect(code(() => { assertCanDeleteCredit(pay(heladera(), [1]).credit); })).toBe('credit-has-payments');
  });

  it('una categoría usada por un crédito no se borra', () => {
    expect(code(() => { assertCanDeleteCategory(HOGAR.id, [], [], [], [heladera()]); })).toBe('in-use');
    expect(() => { assertCanDeleteCategory(OCIO.id, [], [], [], [heladera()]); }).not.toThrow();
  });
});

describe('estado y cuenta por defecto', () => {
  it('ejemplo 7: las cuotas vencidas sin pagar son para confirmar', () => {
    const credit = heladera();
    expect(creditStatus(credit, d('2027-01-14')).toConfirm).toStrictEqual([]);
    expect(creditStatus(credit, d('2027-01-15')).toConfirm.map((item) => item.number)).toStrictEqual([1]);
    expect(creditStatus(credit, d('2027-02-20')).toConfirm.map((item) => item.number)).toStrictEqual([1, 2]);
    const paid = pay(credit, [1]).credit;
    expect(creditStatus(paid, d('2027-02-20')).toConfirm.map((item) => item.number)).toStrictEqual([2]);
    expect(creditStatus(paid, d('2027-02-20')).next?.number).toBe(2);
  });

  it('D4: última usada, después Mercado Pago, después la primera de la moneda, o null', () => {
    const credit = heladera();
    expect(defaultPaymentAccount(credit, ACCOUNTS)?.id).toBe(MP.id);
    expect(defaultPaymentAccount({ ...credit, lastAccountId: EFECTIVO.id }, ACCOUNTS)?.id).toBe(EFECTIVO.id);
    const archived = [{ ...EFECTIVO, archived: true }, MP, DOLARES];
    expect(defaultPaymentAccount({ ...credit, lastAccountId: EFECTIVO.id }, archived)?.id).toBe(MP.id);
    expect(defaultPaymentAccount({ ...credit, lastAccountId: 'borrada' }, [EFECTIVO, DOLARES])?.id).toBe(EFECTIVO.id);
    expect(defaultPaymentAccount({ ...credit, currency: 'USD' }, ACCOUNTS)?.id).toBe(DOLARES.id);
    expect(defaultPaymentAccount(credit, [DOLARES])).toBeNull();
  });

  it('D9: la compra del CSV se reconoce por fecha ±1 día y contado o total; el aviso al crear, igual', () => {
    const credit = heladera();
    expect(creditsMatchingPurchase([credit], d('2026-12-16'), 60_000_000, 'ARS')).toStrictEqual([credit]);
    expect(creditsMatchingPurchase([credit], d('2026-12-14'), 69_600_000, 'ARS')).toStrictEqual([credit]);
    expect(creditsMatchingPurchase([credit], d('2026-12-17'), 60_000_000, 'ARS')).toStrictEqual([]);
    expect(creditsMatchingPurchase([credit], d('2026-12-15'), 5_800_000, 'ARS')).toStrictEqual([]);
    expect(creditsMatchingPurchase([credit], d('2026-12-15'), 60_000_000, 'USD')).toStrictEqual([]);
    const same = expense('99999999-0000-4000-8000-000000000501', '2026-12-16', 60_000_000);
    const late = expense('99999999-0000-4000-8000-000000000502', '2026-12-18', 60_000_000);
    expect(expensesLikePurchase(d('2026-12-15'), [60_000_000, 69_600_000], 'ARS', [same, late], CATEGORIES)).toStrictEqual([same]);
  });
});

describe('forma guardada', () => {
  it('parseCredit conserva las claves desconocidas (crédito, cuota y pago)', () => {
    const paid = pay(heladera(), [1]).credit;
    const raw = JSON.parse(JSON.stringify(paid)) as Record<string, unknown> & { installments: Record<string, unknown>[] };
    raw['extra'] = 1;
    const first = raw.installments[0] ?? {};
    first['extra'] = 2;
    (first['payment'] as Record<string, unknown>)['extra'] = 3;
    const parsed = parseCredit(raw);
    expect(parsed).toMatchObject({ extra: 1 });
    expect(parsed.installments[0]).toMatchObject({ extra: 2, payment: { extra: 3 } });
  });

  it('caso borde 7 y formas inválidas: InvalidEntityError', () => {
    const good = JSON.parse(JSON.stringify(heladera())) as Record<string, unknown> & { installments: Record<string, unknown>[] };
    const swapped = [...good.installments];
    [swapped[0], swapped[1]] = [swapped[1] ?? {}, swapped[0] ?? {}];
    const bad: unknown[] = [
      null,
      { ...good, installments: [] },
      { ...good, installments: swapped },
      { ...good, installments: good.installments.map((item) => ({ ...item, number: 1 })) },
      { ...good, installments: [{ ...good.installments[0], payment: { kind: 'raro', date: '2027-01-15' } }] },
      { ...good, installments: [{ ...good.installments[0], payment: { kind: 'transaction', date: '2027-01-15', transactionId: '' } }] },
      { ...good, installments: [{ ...good.installments[0], payment: { kind: 'none', date: '2027-01-15', transactionId: 'x' } }] },
      { ...good, installments: [{ ...good.installments[0], payment: { kind: 'transaction', date: '2027-01-15', transactionId: 'x', linked: false } }] },
      { ...good, currency: 'EUR' },
      { ...good, provider: ' ' },
      { ...good, cashPriceMinor: 0 },
      { ...good, lastAccountId: '' },
      { ...good, installments: [{ ...good.installments[0], amountMinor: 9_000_000_000_000 }, { ...good.installments[1], amountMinor: 9_000_000_000_000 }] },
    ];
    for (const value of bad) expect(() => parseCredit(value)).toThrow(InvalidEntityError);
  });

  it('parseTransaction: creditId y creditInstallment van juntos', () => {
    const base = expense('99999999-0000-4000-8000-000000000601', '2027-01-14', 100);
    expect(parseTransaction({ ...base, creditId: ID, creditInstallment: 3 })).toMatchObject({ creditId: ID, creditInstallment: 3 });
    for (const bad of [{ creditId: ID }, { creditInstallment: 1 }, { creditId: '', creditInstallment: 1 }, { creditId: ID, creditInstallment: 0 }]) {
      expect(() => parseTransaction({ ...base, ...bad })).toThrow(InvalidEntityError);
    }
  });

  it('parseImportRow: la decisión credit exige creditId y prohíbe transactionId', () => {
    const base = { id: 'r1', provider: 'mercadopago', key: '9|SETTLEMENT|x|1.00' };
    expect(parseImportRow({ ...base, decision: 'credit', creditId: ID })).toStrictEqual({ ...base, decision: 'credit', creditId: ID });
    for (const bad of [
      { ...base, decision: 'credit' },
      { ...base, decision: 'credit', creditId: '' },
      { ...base, decision: 'credit', creditId: ID, transactionId: 't' },
      { ...base, decision: 'ignored', creditId: ID },
      { ...base, decision: 'imported', transactionId: 't', creditId: ID },
    ]) {
      expect(() => parseImportRow(bad)).toThrow(InvalidEntityError);
    }
  });
});

describe('repairCreditLinks (revisión de F11b)', () => {
  it('sin problemas no cambia nada', () => {
    const paid = pay(heladera(), [1]);
    const result = repairCreditLinks([paid.credit], [paid.transaction], []);
    expect(result.changedCredits).toStrictEqual([]);
    expect(result.changedTransactions).toStrictEqual([]);
    expect(result.removedImportRowIds).toStrictEqual([]);
    expect(result.credits[0]).toBe(paid.credit);
  });

  it('un gasto que paga una cuota sin la marca la recupera; uno de otro crédito deja la cuota sin pagar', () => {
    const paid = pay(heladera(), [1]);
    const bare = Object.fromEntries(
      Object.entries(paid.transaction).filter(([name]) => name !== 'creditId' && name !== 'creditInstallment'),
    ) as Transaction;
    const fixed = repairCreditLinks([paid.credit], [bare], []);
    expect(fixed.transactions[0]).toMatchObject({ creditId: ID, creditInstallment: 1 });
    const foreign = repairCreditLinks([paid.credit], [{ ...paid.transaction, creditId: 'otro' }], []);
    expect(foreign.credits[0]?.installments[0]?.payment).toBeUndefined();
    expect(Object.hasOwn(foreign.transactions[0] ?? {}, 'creditId')).toBe(false);
    expect(foreign.transactions).toHaveLength(1);
  });

  it('un gasto de Pagar varias que perdió sus vínculos recupera el grupo si la suma da exacta; si no, solo la primera', () => {
    const group = pay(heladera(), [4, 5, 6]);
    const lost = unpayTransaction(group.credit, group.transaction.id);
    const fixed = repairCreditLinks([lost], [group.transaction], []);
    const linked = (fixed.credits[0]?.installments ?? []).filter((item) => item.payment !== undefined).map((item) => item.number);
    expect(linked).toStrictEqual([4, 5, 6]);
    expect(fixed.credits[0]?.installments[3]?.payment).toMatchObject({ transactionId: group.transaction.id, linked: true });

    // Con Me cobraron menos la suma no da exacta: solo la primera.
    const cheaper = pay(heladera(), [4, 5, 6], { chargedMinor: 15_000_000 });
    const lostCheaper = unpayTransaction(cheaper.credit, cheaper.transaction.id);
    const fixedCheaper = repairCreditLinks([lostCheaper], [cheaper.transaction], []);
    const linkedCheaper = (fixedCheaper.credits[0]?.installments ?? []).filter((item) => item.payment !== undefined).map((item) => item.number);
    expect(linkedCheaper).toStrictEqual([4]);
  });
});
