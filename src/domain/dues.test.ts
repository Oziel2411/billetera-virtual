// Vencimientos (docs/PLAN-F11.md §6, test 1). Datos inventados.
import { describe, expect, it } from 'vitest';
import {
  createCredit,
  createRule,
  duesBanner,
  parseLocalDate,
  pauseRule,
  setStatementDates,
  todayIn,
  upcomingDues,
} from './index';
import type { Card, CardPayment, Category, Currency, DuesInput, LocalDate, RecurringRule, Transaction, YearMonth } from './index';

const d = (text: string): LocalDate => parseLocalDate(text);
const TODAY = todayIn(new Date('2026-12-21T15:00:00Z'));

/** Cierra el 26 y vence el 5: el 21/12 está abierto el resumen de diciembre. */
const visa: Card = { id: '9001', name: 'Visa Ejemplo', closingDay: 26, dueDay: 5, archived: false, overrides: [] };
/** Cierra el 18 y vence el 24: el resumen de diciembre ya cerró y vence en 3 días. */
const master: Card = { ...visa, id: '9002', name: 'Master Ejemplo', closingDay: 18, dueDay: 24 };
const home: Category = { id: '9101', name: 'Vivienda', icon: '🏠', kind: 'expense', archived: false };
const salary: Category = { id: '9102', name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
const account = { id: '9201', name: 'Efectivo', type: 'cash', currency: 'ARS', archived: false } as const;

let nextId = 9300;
function purchase(card: Card, date: string, amountMinor: number, currency: Currency = 'ARS'): Transaction {
  return {
    id: String(nextId++),
    date: d(date),
    amountMinor,
    currency,
    categoryId: home.id,
    note: '',
    source: { kind: 'card', cardId: card.id, installments: 1 },
  };
}
function payment(card: Card, statement: string, appliedMinor: number): CardPayment {
  return {
    id: String(nextId++),
    cardId: card.id,
    statement: statement as YearMonth,
    date: d('2026-12-20'),
    debtCurrency: 'ARS',
    appliedMinor,
  };
}
function rule(id: string, note: string, day: number, categoryId = home.id): RecurringRule {
  return createRule(
    id,
    {
      template: { amountMinor: 50_000_00, currency: 'ARS', categoryId, note, source: { kind: 'account', accountId: account.id } },
      frequency: 'monthly',
      day,
      startDate: '2026-12-01',
    },
    { accounts: [account], cards: [], categories: [home, salary] },
    TODAY,
  );
}
function input(parts: Partial<DuesInput>): DuesInput {
  return { cards: [], transactions: [], cardPayments: [], recurringRules: [], categories: [home, salary], ...parts };
}

describe('upcomingDues: resúmenes de tarjeta', () => {
  const owing = input({ cards: [master], transactions: [purchase(master, '2026-12-10', 80_000_00)] });

  it('un resumen cerrado con saldo que vence en 3 días: pronto o más adelante, según la ventana', () => {
    expect(upcomingDues(owing, TODAY, 5)).toStrictEqual([
      {
        kind: 'card',
        id: master.id,
        ref: '2026-12',
        date: '2026-12-24',
        amounts: { ARS: 80_000_00, USD: 0 },
        label: 'Master Ejemplo · resumen de diciembre',
        days: 3,
        state: 'soon',
      },
    ]);
    expect(upcomingDues(owing, TODAY, 3)[0]?.state).toBe('soon');
    expect(upcomingDues(owing, TODAY, 2)[0]?.state).toBe('later');
  });

  it('el día del vencimiento es "hoy" y al día siguiente, vencido', () => {
    expect(upcomingDues(owing, d('2026-12-24'), 5)[0]).toMatchObject({ state: 'today', days: 0 });
    expect(upcomingDues(owing, d('2026-12-25'), 5)[0]).toMatchObject({ state: 'overdue', days: -1 });
  });

  it('pagado del todo no aparece; con un pago parcial, queda el saldo', () => {
    expect(upcomingDues({ ...owing, cardPayments: [payment(master, '2026-12', 80_000_00)] }, TODAY, 5)).toStrictEqual([]);
    const partial = upcomingDues({ ...owing, cardPayments: [payment(master, '2026-12', 30_000_00)] }, TODAY, 5);
    expect(partial[0]?.amounts).toStrictEqual({ ARS: 50_000_00, USD: 0 });
  });

  it('con saldo solo en dólares aparece con ese monto, y un saldo a favor en pesos no se muestra negativo', () => {
    const usd = input({
      cards: [master],
      transactions: [purchase(master, '2026-12-10', 20_00, 'USD')],
      cardPayments: [payment(master, '2026-12', 1_000_00)],
    });
    expect(upcomingDues(usd, TODAY, 5)[0]?.amounts).toStrictEqual({ ARS: 0, USD: 20_00 });
  });

  it('el resumen abierto nunca aparece, ni una tarjeta archivada', () => {
    const open = input({ cards: [visa], transactions: [purchase(visa, '2026-12-10', 10_000_00)] });
    expect(upcomingDues(open, TODAY, 10)).toStrictEqual([]);
    expect(upcomingDues({ ...owing, cards: [{ ...master, archived: true }] }, TODAY, 5)).toStrictEqual([]);
  });

  it('uno de hace 2 meses sin pagar está vencido, con los días correctos', () => {
    const old = input({ cards: [visa], transactions: [purchase(visa, '2026-10-10', 10_000_00)] });
    expect(upcomingDues(old, TODAY, 5)).toMatchObject([{ ref: '2026-10', date: '2026-11-05', state: 'overdue', days: -46 }]);
  });

  it('uno más viejo que los que muestra Tarjetas no aparece: no habría dónde pagarlo', () => {
    const older = input({ cards: [visa], transactions: [purchase(visa, '2026-09-10', 10_000_00)] });
    expect(upcomingDues(older, TODAY, 5)).toStrictEqual([]);
  });

  it('usa la fecha corregida y trae el pago mínimo', () => {
    const fixed = setStatementDates(master, '2026-12' as YearMonth, '2026-12-18', '2026-12-28', []);
    const withMinimum: Card = {
      ...fixed,
      overrides: fixed.overrides.map((item) => ({ ...item, minimumPaymentMinor: 9_000_00 })),
    };
    expect(upcomingDues({ ...owing, cards: [withMinimum] }, TODAY, 5)).toMatchObject([
      { date: '2026-12-28', days: 7, state: 'later', minimum: { minimumPaymentMinor: 9_000_00, partial: false } },
    ]);
  });

  it('el mínimo baja con los pagos y desaparece cuando está cubierto', () => {
    const fixed = setStatementDates(master, '2026-12' as YearMonth, '2026-12-18', '2026-12-28', []);
    const card: Card = { ...fixed, overrides: fixed.overrides.map((item) => ({ ...item, minimumPaymentMinor: 12_000_00 })) };
    const minimumAfter = (paid: number) =>
      upcomingDues({ ...owing, cards: [card], cardPayments: [payment(master, '2026-12', paid)] }, TODAY, 5)[0]?.minimum;
    expect(minimumAfter(5_000_00)).toStrictEqual({ minimumPaymentMinor: 7_000_00, partial: true });
    expect(minimumAfter(12_000_00)).toBeUndefined();
    expect(minimumAfter(75_000_00)).toBeUndefined();
  });

  it('un total que desborda lanza RangeError', () => {
    const huge = [1, 2].map(() => purchase(master, '2026-12-10', Number.MAX_SAFE_INTEGER));
    expect(() => upcomingDues({ ...owing, transactions: huge }, TODAY, 5)).toThrow(RangeError);
  });
});

describe('upcomingDues: recurrentes', () => {
  it('la de mañana aparece; la de hoy, la vencida y la pausada, no', () => {
    const tomorrow = rule('9401', 'Alquiler', 22);
    const rules = [tomorrow, rule('9402', 'Hoy', 21), rule('9403', 'Vencida', 10)];
    expect(upcomingDues(input({ recurringRules: rules }), TODAY, 5)).toMatchObject([
      { kind: 'recurring', id: '9401', ref: '2026-12', label: 'Alquiler', days: 1, state: 'soon' },
    ]);
    expect(upcomingDues(input({ recurringRules: [pauseRule(tomorrow)] }), TODAY, 5)).toStrictEqual([]);
  });

  it('un ingreso no es un vencimiento', () => {
    expect(upcomingDues(input({ recurringRules: [rule('9401', 'Sueldo', 22, salary.id)] }), TODAY, 5)).toStrictEqual([]);
  });

  it('entra lo que vence a 30 días y no lo que vence a 31', () => {
    const next = { ...rule('9401', 'Expensas', 20), nextPeriod: '2027-01' }; // 20/01: a 30 días
    expect(upcomingDues(input({ recurringRules: [next] }), TODAY, 5)).toMatchObject([{ days: 30, state: 'later' }]);
    expect(upcomingDues(input({ recurringRules: [next] }), d('2026-12-20'), 5)).toStrictEqual([]);
  });
});

describe('orden, día y aviso', () => {
  const mixed = input({
    cards: [visa, master],
    transactions: [
      purchase(master, '2026-12-10', 100),
      purchase(visa, '2026-10-10', 100),
      purchase(visa, '2026-11-10', 100),
    ],
    recurringRules: [rule('9401', 'Alquiler', 24), rule('9402', 'Internet', 22), rule('9403', 'Gimnasio', 30)],
  });

  it('lo vencido primero (lo más viejo arriba), después por fecha y, a igual fecha, la tarjeta antes', () => {
    expect(upcomingDues(mixed, TODAY, 5).map((item) => [item.id, item.date, item.state])).toStrictEqual([
      [visa.id, '2026-11-05', 'overdue'],
      [visa.id, '2026-12-05', 'overdue'],
      ['9402', '2026-12-22', 'soon'],
      [master.id, '2026-12-24', 'soon'],
      ['9401', '2026-12-24', 'soon'],
      ['9403', '2026-12-30', 'later'],
    ]);
  });

  it('el día cambia a las 00:00 de Buenos Aires, no a las 00:00 UTC', () => {
    const due = input({ cards: [master], transactions: [purchase(master, '2026-12-10', 100)] });
    const daysAt = (instant: string): number | undefined => upcomingDues(due, todayIn(new Date(instant)), 5)[0]?.days;
    expect(daysAt('2026-12-22T00:00:00Z')).toBe(3);
    expect(daysAt('2026-12-22T02:59:59Z')).toBe(3);
    expect(daysAt('2026-12-22T03:00:00Z')).toBe(2);
  });

  it('duesBanner cuenta lo vencido y lo que vence hoy o pronto; sin nada de eso, null', () => {
    expect(duesBanner(upcomingDues(mixed, TODAY, 5))).toStrictEqual({ overdue: 2, confirm: 0, soon: 3 });
    expect(duesBanner(upcomingDues(mixed, d('2026-12-24'), 5))).toStrictEqual({ overdue: 2, confirm: 0, soon: 1 });
    expect(duesBanner(upcomingDues(input({ recurringRules: [rule('9403', 'Gimnasio', 30)] }), TODAY, 5))).toBeNull();
    expect(duesBanner([])).toBeNull();
  });
});

describe('cuotas de créditos (F11b)', () => {
  const credit = createCredit(
    '9501',
    {
      provider: 'Mercado Crédito',
      description: 'Heladera',
      categoryId: home.id,
      currency: 'ARS',
      purchaseDate: '2026-11-20',
      count: 3,
      amount: { kind: 'installment', amountMinor: 58_000_00 },
      firstDue: '2026-12-20',
    },
    [home, salary],
    TODAY,
  );

  it('una cuota que ya venció o vence hoy está para confirmar, nunca vencida; las otras siguen la ventana', () => {
    const items = upcomingDues(input({ credits: [credit] }), TODAY, 5);
    expect(items.map((item) => [item.ref, item.date, item.state, item.label])).toStrictEqual([
      ['1', '2026-12-20', 'confirm', 'Heladera · cuota 1 de 3'],
      ['2', '2027-01-20', 'later', 'Heladera · cuota 2 de 3'],
    ]);
    expect(items[0]?.amounts).toStrictEqual({ ARS: 58_000_00, USD: 0 });
    expect(upcomingDues(input({ credits: [credit] }), d('2026-12-20'), 5)[0]?.state).toBe('confirm');
    expect(upcomingDues(input({ credits: [credit] }), d('2027-01-17'), 5).map((item) => item.state)).toStrictEqual(['confirm', 'soon']);
  });

  it('una cuota pagada no aparece, y el aviso cuenta las cuotas para confirmar', () => {
    const paid = { ...credit, installments: credit.installments.map((item) => (item.number === 1 ? { ...item, payment: { kind: 'none' as const, date: d('2026-12-20') } } : item)) };
    expect(upcomingDues(input({ credits: [paid] }), TODAY, 5).map((item) => item.ref)).toStrictEqual(['2']);
    expect(duesBanner(upcomingDues(input({ credits: [credit] }), TODAY, 5))).toStrictEqual({ overdue: 0, confirm: 1, soon: 0 });
    expect(duesBanner(upcomingDues(input({ credits: [paid] }), TODAY, 5))).toBeNull();
  });
});
