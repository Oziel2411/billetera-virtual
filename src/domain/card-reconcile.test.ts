import { describe, expect, it } from 'vitest';
import {
  cancelCandidates,
  cardDaysFrom,
  cardIdForLast4,
  extendPurchase,
  installmentLink,
  classifyStatement,
  matchCardCandidates,
  parseGaliciaVisa,
  parseLocalDate,
  planStatementDates,
  purchaseFor,
  statementPeriodOf,
  suggestedCategoryId,
  statementFor,
  takenTransactionIds,
} from './index';
import type { Card, Category, CardPayment, ImportRow, StatementLine, Transaction, YearMonth } from './index';
import { DEFAULT_CONSUMOS, statementItems } from './galicia-visa.fixture';
import type { FixtureConsumo } from './galicia-visa.fixture';

const VISA: Card = { id: 'k-visa', name: 'Visa', closingDay: 27, dueDay: 9, archived: false, overrides: [] };
const OTHER: Card = { id: 'k-otra', name: 'Otra', closingDay: 27, dueDay: 9, archived: false, overrides: [] };
const SUPER: Category = { id: 'c-super', name: 'Supermercado', icon: '🛒', kind: 'expense', archived: false };
const SALUD: Category = { id: 'c-salud', name: 'Salud', icon: '💊', kind: 'expense', archived: true };
const SUELDO: Category = { id: 'c-sueldo', name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
const NOV = '2026-11' as YearMonth;

/** El valor, o falla el test si falta. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Falta un dato del fixture.');
  return value;
}

function statementOf(consumos: readonly FixtureConsumo[]) {
  return parseGaliciaVisa(statementItems({ consumos }));
}

function lineOf(consumo: FixtureConsumo): StatementLine {
  const line = statementOf([consumo]).lines[0];
  if (line === undefined) throw new Error('sin líneas');
  return line;
}

function cardTx(
  id: string,
  date: string,
  amountMinor: number,
  options: { installments?: number; cardId?: string; currency?: 'ARS' | 'USD'; note?: string; categoryId?: string } = {},
): Transaction {
  return {
    id,
    date: parseLocalDate(date),
    amountMinor,
    currency: options.currency ?? 'ARS',
    categoryId: options.categoryId ?? SUPER.id,
    note: options.note ?? '',
    source: { kind: 'card', cardId: options.cardId ?? VISA.id, installments: options.installments ?? 1 },
  };
}

function markOf(key: string, transactionId: string, decision: 'imported' | 'matched' = 'imported'): ImportRow {
  return { id: `m-${transactionId}-${String(key.length)}`, provider: 'galicia-visa', key, decision, transactionId };
}

const SINGLE: FixtureConsumo = { date: '03-11-26', mark: '*', reference: 'SUPERMERCADO EJEMPLO', voucher: '012345', ars: 33_333_33 };
const PLAN_01: FixtureConsumo = { date: '12-11-26', reference: 'FARMACIA INVENTADA', installment: '01/06', voucher: '778899', ars: 5_000_00 };
const PLAN_03: FixtureConsumo = { date: '06-09-26', reference: 'TIENDA EJEMPLO', installment: '03/06', voucher: '004321', ars: 2_000_00 };

describe('statementPeriodOf', () => {
  it('un cierre a mitad de mes es de ese mes', () => {
    expect(statementPeriodOf(VISA, parseLocalDate('2026-11-26'))).toStrictEqual({ period: '2026-11', daysOff: 1 });
  });

  it('un cierre del 2 del mes siguiente sigue siendo el período del mes anterior', () => {
    const card: Card = { ...VISA, closingDay: 31 };
    expect(statementPeriodOf(card, parseLocalDate('2027-01-02'))?.period).toBe('2026-12');
  });

  it('una tarjeta con otro cierre queda lejos: daysOff grande', () => {
    const card: Card = { ...VISA, closingDay: 10 };
    const result = statementPeriodOf(card, parseLocalDate('2026-11-27'));
    expect(Math.abs(result?.daysOff ?? 0)).toBeGreaterThan(10);
  });
});

describe('planStatementDates', () => {
  const statement = statementOf(DEFAULT_CONSUMOS);
  // La app espera el cierre el 26: el PDF dice 27.
  const CARD: Card = { ...VISA, closingDay: 26 };

  it('aplica el cierre y el vencimiento del resumen anterior, del actual y del siguiente', () => {
    const plan = planStatementDates(CARD, NOV, statement.dates, []);
    expect(plan.applied).toStrictEqual([
      { period: '2026-10', closing: '2026-10-29', due: '2026-11-10' },
      { period: '2026-11', closing: '2026-11-27', due: '2026-12-09' },
      { period: '2026-12', closing: '2026-12-23', due: '2027-01-05' },
    ]);
    expect(plan.skipped).toStrictEqual([]);
  });

  it('lo que ya coincide no se vuelve a escribir', () => {
    const plan = planStatementDates(CARD, NOV, statement.dates, []);
    const again = planStatementDates(plan.card, NOV, statement.dates, []);
    expect(again.applied).toStrictEqual([]);
  });

  it('un resumen con pagos no se toca, y se informa', () => {
    const payment = { id: 'p', cardId: VISA.id, statement: NOV } as unknown as CardPayment;
    const plan = planStatementDates(CARD, NOV, statement.dates, [payment]);
    expect(plan.skipped.map((s) => [s.period, s.reason])).toContainEqual(['2026-11', 'statement-paid']);
    expect(plan.applied.some((a) => a.period === NOV)).toBe(false);
  });

  it('con las fechas aplicadas, una compra del día del cierre del PDF cae en el resumen', () => {
    const card: Card = { ...VISA, closingDay: 25 };
    const plan = planStatementDates(card, NOV, statement.dates, []);
    const line = lineOf({ ...SINGLE, date: '27-11-26' });
    const result = classifyStatement({ ...statement, lines: [line], charges: [] }, plan.card, NOV, [], []);
    expect(result.pending[0]?.outOfPeriod).toBeNull();
    const without = classifyStatement({ ...statement, lines: [line], charges: [] }, card, NOV, [], []);
    expect(without.pending[0]?.outOfPeriod).toBe('2026-12');
  });
});

describe('purchaseFor (decisión 6)', () => {
  it('en un pago: la compra con su fecha y su monto', () => {
    expect(purchaseFor(lineOf(SINGLE), VISA, NOV)).toStrictEqual({
      date: '2026-11-03',
      amountMinor: 33_333_33,
      installments: 1,
      note: 'SUPERMERCADO EJEMPLO',
      rest: false,
    });
  });

  it('01/06: la compra completa, con 6 cuotas y cuota × 6', () => {
    expect(purchaseFor(lineOf(PLAN_01), VISA, NOV)).toMatchObject({ date: '2026-11-12', amountMinor: 30_000_00, installments: 6, rest: false });
  });

  it('03/06 sin compra: lo que falta, 4 cuotas, con fecha del cierre', () => {
    expect(purchaseFor(lineOf(PLAN_03), VISA, NOV)).toStrictEqual({
      date: '2026-11-27',
      amountMinor: 8_000_00,
      installments: 4,
      note: 'Cuotas 3 a 6 de 6 · TIENDA EJEMPLO',
      rest: true,
    });
  });

  it('06/06 sin compra: una cuota', () => {
    const line = lineOf({ ...PLAN_03, installment: '06/06' });
    expect(purchaseFor(line, VISA, NOV)).toMatchObject({ installments: 1, amountMinor: 2_000_00, note: 'Cuota 6 de 6 · TIENDA EJEMPLO' });
  });

  it('un crédito no crea nada', () => {
    expect(purchaseFor(lineOf({ ...SINGLE, ars: -1_00 }), VISA, NOV)).toBeNull();
  });
});

describe('classifyStatement', () => {
  it('lo ya procesado no se muestra', () => {
    const statement = statementOf([SINGLE]);
    const line = must(statement.lines[0]);
    const result = classifyStatement(statement, VISA, NOV, [], [{ id: 'm', provider: 'galicia-visa', key: line.key, decision: 'ignored' }]);
    expect(result.pending).toHaveLength(0);
    expect(result.processed).toHaveLength(1);
    expect(result.charges).toHaveLength(3);
  });

  it('02/06 con la 01/06 ya importada se marca sola, aunque cambie el comprobante', () => {
    const first = lineOf(PLAN_01);
    const plan = cardTx('t-plan', '2026-10-12', 30_000_00, { installments: 6 });
    // La compra se hizo en octubre: la cuota 2 cae en noviembre.
    const second = statementOf([{ ...PLAN_01, date: '12-10-26', installment: '02/06', voucher: '999999' }]);
    const firstOct = lineOf({ ...PLAN_01, date: '12-10-26' });
    const result = classifyStatement(second, VISA, NOV, [plan], [markOf(firstOct.key, plan.id)]);
    expect(result.auto).toStrictEqual([{ line: second.lines[0], transactionId: plan.id }]);
    expect(result.pending).toHaveLength(0);
    expect(first.purchaseKey).not.toBe('');
  });

  it('si la compra se borró, la cuota queda pendiente y se puede crear', () => {
    const firstOct = lineOf({ ...PLAN_01, date: '12-10-26' });
    const second = statementOf([{ ...PLAN_01, date: '12-10-26', installment: '02/06' }]);
    const result = classifyStatement(second, VISA, NOV, [], [markOf(firstOct.key, 't-borrada')]);
    expect(result.auto).toHaveLength(0);
    expect(result.pending[0]?.plan).toBeNull();
    expect(result.pending[0]?.purchase).not.toBeNull();
  });

  it('si la compra existe pero no tiene cargo en el resumen (el PDF del mes anterior), queda pendiente sin crear', () => {
    const plan = cardTx('t-plan', '2026-10-12', 30_000_00, { installments: 6 });
    const firstOct = lineOf({ ...PLAN_01, date: '12-10-26' });
    const second = statementOf([{ ...PLAN_01, date: '12-10-26', installment: '02/06' }]);
    const result = classifyStatement(second, VISA, '2026-09' as YearMonth, [plan], [markOf(firstOct.key, plan.id)]);
    expect(result.auto).toHaveLength(0);
    expect(result.pending[0]?.plan?.id).toBe(plan.id);
    expect(result.pending[0]?.purchase).toBeNull();
  });

  it('si la compra existe con otro monto, queda pendiente sin crear', () => {
    const plan = cardTx('t-plan', '2026-10-12', 60_000_00, { installments: 6 });
    const firstOct = lineOf({ ...PLAN_01, date: '12-10-26' });
    const second = statementOf([{ ...PLAN_01, date: '12-10-26', installment: '02/06' }]);
    const result = classifyStatement(second, VISA, NOV, [plan], [markOf(firstOct.key, plan.id)]);
    expect(result.auto).toHaveLength(0);
    expect(result.pending[0]?.purchase).toBeNull();
  });

  it('en un pago, dos compras iguales el mismo día son dos compras (sin clave de compra)', () => {
    const statement = statementOf([SINGLE, SINGLE]);
    const [a] = statement.lines;
    const result = classifyStatement(statement, VISA, NOV, [cardTx('t1', '2026-11-03', 33_333_33)], [markOf(must(a).key, 't1')]);
    expect(result.pending).toHaveLength(1);
    expect(result.pending[0]?.purchase).not.toBeNull();
  });

  it('una compra anterior al cierre previo avisa en qué resumen cae', () => {
    const statement = statementOf([{ ...SINGLE, date: '20-10-26' }]);
    const result = classifyStatement(statement, VISA, NOV, [], []);
    expect(result.pending[0]?.outOfPeriod).toBe('2026-10');
  });
});

describe('matchCardCandidates (decisión 7)', () => {
  it('en un pago: mismo monto a ±3 días sí, a 4 días no (R5)', () => {
    const line = lineOf(SINGLE);
    const txs = [
      cardTx('t-igual', '2026-11-03', 33_333_33),
      cardTx('t-antes', '2026-11-02', 33_333_33),
      cardTx('t-lejos', '2026-11-07', 33_333_33),
      cardTx('t-otro-monto', '2026-11-03', 33_333_34),
    ];
    expect(matchCardCandidates(line, VISA, NOV, txs, new Set()).map((tx) => tx.id)).toStrictEqual(['t-igual', 't-antes']);
  });

  it('otra tarjeta, otra moneda, en cuotas o ya vinculada no son candidatas', () => {
    const line = lineOf(SINGLE);
    const txs = [
      cardTx('t-otra', '2026-11-03', 33_333_33, { cardId: OTHER.id }),
      cardTx('t-usd', '2026-11-03', 33_333_33, { currency: 'USD' }),
      cardTx('t-cuotas', '2026-11-03', 33_333_33, { installments: 3 }),
      cardTx('t-tomada', '2026-11-03', 33_333_33),
    ];
    expect(matchCardCandidates(line, VISA, NOV, txs, new Set(['t-tomada']))).toStrictEqual([]);
  });

  it('en cuotas: el total difiere de cuota × MM en menos de MM centavos', () => {
    const line = lineOf(PLAN_01); // 5.000,00 × 6 = 30.000,00
    const txs = [
      cardTx('t-justo', '2026-11-12', 30_000_00, { installments: 6 }),
      cardTx('t-borde', '2026-11-12', 30_000_05, { installments: 6 }),
      cardTx('t-fuera', '2026-11-12', 30_100_00, { installments: 6 }),
      cardTx('t-otras-cuotas', '2026-11-12', 30_000_00, { installments: 3 }),
    ];
    expect(matchCardCandidates(line, VISA, NOV, txs, new Set()).map((tx) => tx.id)).toStrictEqual(['t-borde', 't-justo']);
  });

  it('las otras cuotas de la misma compra no cuentan como "ya vinculada"', () => {
    const line = lineOf({ ...PLAN_01, installment: '02/06' });
    const otherCuota = lineOf(PLAN_01);
    const taken = takenTransactionIds([markOf(otherCuota.key, 't-plan'), markOf('galicia-visa|9999|x|y|1|1|z|ARS|1|1', 't-otra')], line);
    expect(taken.has('t-plan')).toBe(false);
    expect(taken.has('t-otra')).toBe(true);
  });
});

describe('cancelCandidates (decisión 8)', () => {
  it('un crédito ofrece anular una compra del mismo monto, de este resumen o del anterior', () => {
    const credit = lineOf({ date: '21-11-26', reference: 'DEVOLUCION', voucher: '1', ars: -2_500_00 });
    const txs = [
      cardTx('t-este', '2026-11-10', 2_500_00),
      cardTx('t-anterior', '2026-10-10', 2_500_00),
      cardTx('t-viejo', '2026-08-10', 2_500_00),
      cardTx('t-otro-monto', '2026-11-10', 2_600_00),
    ];
    expect(cancelCandidates(credit, VISA, txs, NOV, new Set()).map((tx) => tx.id)).toStrictEqual(['t-este', 't-anterior']);
  });

  it('sin compra igual, no ofrece nada; y una compra no es un crédito', () => {
    const credit = lineOf({ date: '21-11-26', reference: 'DEVOLUCION', voucher: '1', ars: -2_500_00 });
    expect(cancelCandidates(credit, VISA, [], NOV, new Set())).toStrictEqual([]);
    expect(cancelCandidates(lineOf(SINGLE), VISA, [cardTx('t', '2026-11-03', 33_333_33)], NOV, new Set())).toStrictEqual([]);
  });
});

describe('suggestedCategoryId (decisión 5)', () => {
  it('la categoría del movimiento más reciente con esa misma nota', () => {
    const txs = [
      cardTx('t-viejo', '2026-09-01', 1_00, { note: 'SUPERMERCADO EJEMPLO', categoryId: 'c-otra' }),
      cardTx('t-nuevo', '2026-10-01', 1_00, { note: 'SUPERMERCADO EJEMPLO', categoryId: SUPER.id }),
    ];
    const other: Category = { ...SUPER, id: 'c-otra', name: 'Otra' };
    expect(suggestedCategoryId('SUPERMERCADO EJEMPLO', txs, [SUPER, other])).toBe(SUPER.id);
  });

  it('no sugiere categorías archivadas, de ingreso ni sin coincidencia', () => {
    const txs = [
      cardTx('t1', '2026-10-01', 1_00, { note: 'FARMACIA', categoryId: SALUD.id }),
      cardTx('t2', '2026-10-01', 1_00, { note: 'SUELDO', categoryId: SUELDO.id }),
    ];
    expect(suggestedCategoryId('FARMACIA', txs, [SALUD, SUELDO])).toBeNull();
    expect(suggestedCategoryId('SUELDO', txs, [SALUD, SUELDO])).toBeNull();
    expect(suggestedCategoryId('OTRA COSA', txs, [SALUD, SUELDO])).toBeNull();
  });
});

describe('planStatementDates: el resumen anterior y el pago mínimo (R4b)', () => {
  const statement = statementOf(DEFAULT_CONSUMOS);
  // La tarjeta cierra ~31: el banco cerró octubre el 29 (el PDF lo dice en "Cierre anterior").
  const CARD: Card = { ...VISA, closingDay: 31, dueDay: 10 };

  it('corrige primero el resumen anterior, después el actual (con el mínimo) y el siguiente', () => {
    const plan = planStatementDates(CARD, NOV, statement.dates, [], statement.minimumPayment);
    expect(plan.applied).toStrictEqual([
      { period: '2026-10', closing: '2026-10-29', due: '2026-11-10' },
      { period: '2026-11', closing: '2026-11-27', due: '2026-12-09', minimumPaymentMinor: 12_345_00 },
      { period: '2026-12', closing: '2026-12-23', due: '2027-01-05' },
    ]);
  });

  it('las compras del 30 y 31 de octubre pasan al resumen de noviembre', () => {
    const october = statementFor(CARD, parseLocalDate('2026-10-30'));
    expect(october).toBe('2026-10');
    const plan = planStatementDates(CARD, NOV, statement.dates, [], statement.minimumPayment);
    expect(statementFor(plan.card, parseLocalDate('2026-10-30'))).toBe(NOV);
    expect(statementFor(plan.card, parseLocalDate('2026-10-31'))).toBe(NOV);
    expect(statementFor(plan.card, parseLocalDate('2026-10-29'))).toBe('2026-10');
  });

  it('al volver a abrir el PDF: solo falta el anterior, si antes no se corrigió', () => {
    const before = planStatementDates(CARD, NOV, { ...statement.dates, previousClosing: null, previousDue: null }, [], null);
    const again = planStatementDates(before.card, NOV, statement.dates, [], null);
    expect(again.applied.map((item) => item.period)).toStrictEqual(['2026-10']);
    const done = planStatementDates(again.card, NOV, statement.dates, [], null);
    expect(done.applied).toStrictEqual([]);
  });

  it('un mínimo nuevo se vuelve a aplicar; el mismo, no', () => {
    const first = planStatementDates(CARD, NOV, statement.dates, [], statement.minimumPayment);
    expect(planStatementDates(first.card, NOV, statement.dates, [], statement.minimumPayment).applied).toStrictEqual([]);
    const changed = planStatementDates(first.card, NOV, statement.dates, [], { ars: 1_00, usd: 2_00 });
    expect(changed.applied).toStrictEqual([
      { period: '2026-11', closing: '2026-11-27', due: '2026-12-09', minimumPaymentMinor: 1_00, minimumPaymentUsdMinor: 2_00 },
    ]);
  });

  it('si el anterior tiene pagos, se saltea; si el actual tiene pagos, tampoco se guarda el mínimo', () => {
    const paidOct = { id: 'p1', cardId: VISA.id, statement: '2026-10' } as unknown as CardPayment;
    const plan = planStatementDates(CARD, NOV, statement.dates, [paidOct], statement.minimumPayment);
    expect(plan.skipped).toContainEqual({ period: '2026-10', reason: 'statement-paid' });
    expect(plan.applied.map((item) => item.period)).toStrictEqual(['2026-11', '2026-12']);

    const paidNov = { id: 'p2', cardId: VISA.id, statement: NOV } as unknown as CardPayment;
    const locked = planStatementDates(CARD, NOV, statement.dates, [paidNov], statement.minimumPayment);
    expect(locked.applied.some((item) => item.minimumPaymentMinor !== undefined)).toBe(false);
    expect(locked.skipped.map((item) => item.period)).toContain(NOV);
  });
});

describe('resúmenes viejos (R5)', () => {
  const OCT = '2026-10' as YearMonth;
  const rest = cardTx('t-resto', '2026-11-27', 8_000_00, { installments: 4, note: 'Cuotas 3 a 6 de 6 · TIENDA EJEMPLO' });

  it('la cuota anterior extiende "lo que falta": mismo id, una cuota más y la nota al día', () => {
    const line = lineOf({ ...PLAN_03, installment: '02/06' });
    expect(installmentLink(line, VISA, rest, OCT)).toBe('extends');
    expect(extendPurchase(line, VISA, rest, OCT)).toStrictEqual({
      ...rest,
      date: '2026-10-27',
      amountMinor: 10_000_00,
      note: 'Cuotas 2 a 6 de 6 · TIENDA EJEMPLO',
      source: { kind: 'card', cardId: VISA.id, installments: 5 },
    });
  });

  it('la cuota 1 la completa con la fecha real; una nota escrita a mano no se toca', () => {
    const line = lineOf({ ...PLAN_03, installment: '01/06' });
    const longer = extendPurchase(line, VISA, { ...rest, note: 'Regalo' }, '2026-09' as YearMonth);
    expect(longer).toMatchObject({ date: '2026-09-06', amountMinor: 12_000_00, note: 'Regalo', source: { installments: 6 } });
  });

  it('no extiende si no coinciden el mes, el monto, la moneda o la tarjeta', () => {
    const line = lineOf({ ...PLAN_03, installment: '02/06' });
    expect(installmentLink(line, VISA, rest, '2026-09' as YearMonth)).toBeNull();
    expect(installmentLink(line, VISA, { ...rest, amountMinor: 9_000_00 }, OCT)).toBeNull();
    expect(installmentLink(line, VISA, { ...rest, currency: 'USD' }, OCT)).toBeNull();
    expect(installmentLink(line, OTHER, rest, OCT)).toBeNull();
    expect(installmentLink(lineOf({ ...PLAN_03, installment: '03/06' }), VISA, rest, NOV)).toBe('covers');
  });

  it('una marca con el mismo número de cuota es de otra compra; con otro número, puede ser la misma aunque cambie la clave', () => {
    const line = lineOf({ ...PLAN_03, installment: '02/06' });
    const sameNumber = lineOf({ ...PLAN_03, installment: '02/06', reference: 'OTRA EJEMPLO' });
    const otherNumber = lineOf({ ...PLAN_03, reference: 'OTRO TEXTO' });
    expect(takenTransactionIds([markOf(sameNumber.key, 't-a')], line).has('t-a')).toBe(true);
    expect(takenTransactionIds([markOf(otherNumber.key, 't-a')], line).has('t-a')).toBe(false);
  });

  it('la tarjeta se reconoce por los últimos 4 de las marcas', () => {
    const line = lineOf(SINGLE);
    const txs = [cardTx('t1', '2026-11-03', 33_333_33, { cardId: OTHER.id })];
    expect(cardIdForLast4([line.cardLast4], [markOf(line.key, 't1')], txs)).toBe(OTHER.id);
    expect(cardIdForLast4(['0000'], [markOf(line.key, 't1')], txs)).toBeNull();
  });

  it('los días de la tarjeta nueva salen del PDF, y dejan aplicar todas sus fechas', () => {
    const dates = statementOf([SINGLE]).dates;
    expect(cardDaysFrom(dates)).toStrictEqual({ closingDay: 27, dueDay: 9 });
    // El de diciembre cerró el 2 de enero: el día de cierre sale de otro de los tres.
    const january = parseGaliciaVisa(
      statementItems({ consumos: [SINGLE], dates: ['27-Nov-26', '09-Dic-26', '02-Ene-27', '13-Ene-27', '28-Ene-27', '09-Feb-27'] }),
    ).dates;
    const card: Card = { ...VISA, ...cardDaysFrom(january) };
    const period = statementPeriodOf(card, january.closing);
    expect(period?.period).toBe('2026-12');
    expect(planStatementDates(card, '2026-12' as YearMonth, january, []).skipped).toStrictEqual([]);
  });
});
