// Presupuestos (docs/PLAN-F10.md §2). Datos inventados: ids con 9, "Visa Ejemplo" con cierre el 26.
import { describe, expect, it } from 'vitest';
import {
  InvalidEntityError,
  MAX_AMOUNT_MINOR,
  MAX_BUDGET_LIMITS,
  ValidationError,
  assertCanDeleteCategory,
  budgetAlert,
  budgetLevel,
  budgetLines,
  budgetPercent,
  categoryLimitsSum,
  createBudget,
  flowMonthOf,
  limitFor,
  monthSummary,
  parseBudget,
  setBudgetAmount,
  shiftMonth,
  todayIn,
} from './index';
import type { Budget, BudgetLimit, Card, Category, Currency, LocalDate, Transaction, YearMonth } from './index';

function ym(text: string): YearMonth {
  return text as YearMonth;
}
function day(text: string): LocalDate {
  return text as LocalDate;
}

const TODAY = todayIn(new Date('2026-12-21T15:00:00Z'));
const NOV = ym('2026-11');
const DEC = ym('2026-12');
const JAN = ym('2027-01');

const SUPER = '99999999-0000-4000-8000-000000000001';
const ROPA = '99999999-0000-4000-8000-000000000002';
const SUSC = '99999999-0000-4000-8000-000000000003';
const SUELDO = '99999999-0000-4000-8000-000000000004';
const VIEJA = '99999999-0000-4000-8000-000000000005';
const CUENTA = '99999999-0000-4000-8000-000000000010';
const VISA = '99999999-0000-4000-8000-000000000020';

const CATEGORIES: readonly Category[] = [
  { id: SUPER, name: 'Supermercado', icon: '🛒', kind: 'expense', archived: false },
  { id: ROPA, name: 'Ropa', icon: '👕', kind: 'expense', archived: false },
  { id: SUSC, name: 'Suscripciones', icon: '📺', kind: 'expense', archived: false },
  { id: SUELDO, name: 'Sueldo', icon: '💼', kind: 'income', archived: false },
  { id: VIEJA, name: 'Vieja', icon: '📦', kind: 'expense', archived: true },
];

const CARDS: readonly Card[] = [
  { id: VISA, name: 'Visa Ejemplo', closingDay: 26, dueDay: 5, archived: false, overrides: [] },
];

let seq = 100;
function tx(
  date: string,
  amountMinor: number,
  categoryId: string,
  options: { card?: number; currency?: Currency; cardId?: string } = {},
): Transaction {
  seq += 1;
  return {
    id: `99999999-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    date: day(date),
    amountMinor,
    currency: options.currency ?? 'ARS',
    categoryId,
    note: '',
    source:
      options.card === undefined
        ? { kind: 'account', accountId: CUENTA }
        : { kind: 'card', cardId: options.cardId ?? VISA, installments: options.card },
  };
}

// Diciembre 2026: $ 250.000 de súper con cuenta, $ 90.000 de súper en el resumen de diciembre,
// $ 20.000 de la cuota de ropa (12 de $ 20.000 desde agosto), US$ 20 de una suscripción y el sueldo.
const DATASET: readonly Transaction[] = [
  tx('2026-12-05', 25_000_000, SUPER),
  tx('2026-12-10', 9_000_000, SUPER, { card: 1 }),
  tx('2026-08-10', 24_000_000, ROPA, { card: 12 }),
  tx('2026-12-12', 2000, SUSC, { card: 1, currency: 'USD' }),
  tx('2026-12-01', 100_000_000, SUELDO),
];

function budget(id: number, scope: Budget['scope'], limits: BudgetLimit[], currency: Currency = 'ARS'): Budget {
  return { id: `99999999-0000-4000-8000-0000000009${String(id).padStart(2, '0')}`, scope, currency, limits };
}
const cat = (categoryId: string): Budget['scope'] => ({ kind: 'category', categoryId });
const lim = (from: string, amountMinor: number): BudgetLimit => ({ from: ym(from), amountMinor });

const B_SUPER = budget(1, cat(SUPER), [lim('2026-12', 40_000_000)]);
const B_ROPA = budget(2, cat(ROPA), [lim('2026-12', 5_000_000)]);
const B_SUSC = budget(3, cat(SUSC), [lim('2026-12', 3_000_000)]);
const B_TOTAL = budget(4, { kind: 'total' }, [lim('2026-12', 45_000_000)]);

/** El código del ValidationError que lanza, o undefined. */
function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof ValidationError ? error.code : 'otro';
  }
  return undefined;
}

function lineOf(lines: ReturnType<typeof budgetLines>, b: Budget) {
  const line = lines.find((candidate) => candidate.budget === b);
  if (line === undefined) throw new Error('sin línea');
  return line;
}

describe('budgetLines: ejemplos del plan', () => {
  const lines = budgetLines(DEC, [B_SUSC, B_ROPA, B_TOTAL, B_SUPER], DATASET, CARDS, CATEGORIES);

  it('1. normal: $ 340.000 de $ 400.000, 85 %, cerca', () => {
    const line = lineOf(lines, B_SUPER);
    expect(line.spentMinor).toBe(34_000_000);
    expect(line.percent).toBe(85);
    expect(line.level).toBe('near');
    expect(line.remainingMinor).toBe(6_000_000);
    expect(line.installmentsMinor).toBe(0);
  });

  it('3. cuotas: la ropa arranca en $ 20.000 de cuotas', () => {
    const line = lineOf(lines, B_ROPA);
    expect(line.spentMinor).toBe(2_000_000);
    expect(line.installmentsMinor).toBe(2_000_000);
    expect(line.percent).toBe(40);
    expect(line.level).toBe('ok');
  });

  it('6. dólares: no cuentan en el tope en pesos, y se informan aparte', () => {
    const line = lineOf(lines, B_SUSC);
    expect(line.spentMinor).toBe(0);
    expect(line.otherCurrencyMinor).toBe(2000);
  });

  it('7. total: es "Gastos" del Resumen en flujo', () => {
    const line = lineOf(lines, B_TOTAL);
    expect(line.spentMinor).toBe(36_000_000);
    expect(line.spentMinor).toBe(monthSummary(DEC, DATASET, CARDS, CATEGORIES, 'flow').byCurrency.ARS.expense);
    expect(line.installmentsMinor).toBe(2_000_000);
    expect(line.otherCurrencyMinor).toBe(0);
  });

  it('el orden: total, después de mayor a menor %, y a igual % por nombre', () => {
    expect(lines.map((line) => line.budget)).toStrictEqual([B_TOTAL, B_SUPER, B_ROPA, B_SUSC]);
  });

  it('9. un presupuesto no existe antes de su primer mes', () => {
    expect(budgetLines(NOV, [B_SUPER], DATASET, CARDS, CATEGORIES)).toStrictEqual([]);
  });

  it('un mes futuro muestra las cuotas ya comprometidas', () => {
    const line = lineOf(budgetLines(JAN, [B_ROPA], DATASET, CARDS, CATEGORIES), B_ROPA);
    expect(line.spentMinor).toBe(2_000_000);
    expect(line.installmentsMinor).toBe(2_000_000);
  });
});

describe('coherencia con el Resumen en flujo', () => {
  const extra: Transaction[] = [
    ...DATASET,
    tx('2026-11-28', 3_000_000, SUPER, { card: 3 }),
    tx('2026-12-27', 1_500_000, ROPA, { card: 1 }),
    tx('2026-12-03', 5000, ROPA, { currency: 'USD' }),
    tx('2026-12-04', 700_000, SUPER, { card: 1, cardId: '99999999-0000-4000-8000-000000000099' }),
    tx('2026-12-06', 800_000, '99999999-0000-4000-8000-000000000098'),
    tx('2026-12-07', 900_000, VIEJA),
  ];
  const ids = [SUPER, ROPA, SUSC, VIEJA];

  it('cada categoría y el total dan lo mismo que monthSummary(…, flow), en cada moneda y mes', () => {
    let month: YearMonth | null = ym('2026-08');
    for (let index = 0; index < 12 && month !== null; index += 1) {
      for (const currency of ['ARS', 'USD'] as const) {
        const budgets = [
          ...ids.map((id, n) => budget(10 + n, cat(id), [lim('2026-01', 100)], currency)),
          budget(20, { kind: 'total' }, [lim('2026-01', 100)], currency),
        ];
        const lines = budgetLines(month, budgets, extra, CARDS, CATEGORIES);
        const summary = monthSummary(month, extra, CARDS, CATEGORIES, 'flow').byCurrency[currency];
        for (const line of lines) {
          if (line.budget.scope.kind === 'total') {
            expect(line.spentMinor).toBe(summary.expense);
          } else {
            const categoryId = line.budget.scope.categoryId;
            const expected = summary.byCategory.find((share) => share.categoryId === categoryId)?.amountMinor ?? 0;
            expect(line.spentMinor).toBe(expected);
          }
        }
      }
      month = shiftMonth(month, 1);
    }
  });
});

describe('niveles y %', () => {
  it('4. umbrales exactos con un tope de $ 100.000, comparando centavos', () => {
    const limit = 10_000_000;
    expect(budgetLevel(7_999_999, limit)).toBe('ok');
    expect(budgetPercent(7_999_999, limit)).toBe(79);
    expect(budgetLevel(8_000_000, limit)).toBe('near');
    expect(budgetLevel(9_999_950, limit)).toBe('near');
    expect(budgetPercent(9_999_950, limit)).toBe(99);
    expect(budgetLevel(10_000_000, limit)).toBe('reached');
    expect(budgetLevel(10_000_001, limit)).toBe('reached');
  });

  it('0 gastado: 0 % y bien', () => {
    expect(budgetLevel(0, 100)).toBe('ok');
    expect(budgetPercent(0, 100)).toBe(0);
  });

  it('montos cerca del máximo no desbordan', () => {
    expect(budgetLevel(MAX_AMOUNT_MINOR - 1, MAX_AMOUNT_MINOR)).toBe('near');
    expect(budgetPercent(MAX_AMOUNT_MINOR * 500, MAX_AMOUNT_MINOR)).toBe(50_000);
    expect(budgetLevel(1, 1)).toBe('reached');
    expect(budgetLevel(0, 4)).toBe('ok');
    expect(budgetLevel(4, 5)).toBe('near');
  });

  it('una suma que se sale de los enteros seguros lanza RangeError', () => {
    const huge = Array.from({ length: 1000 }, () => tx('2026-12-02', MAX_AMOUNT_MINOR, SUPER));
    expect(() => budgetLines(DEC, [B_SUPER], huge, CARDS, CATEGORIES)).toThrow(RangeError);
  });
});

describe('categorías raras', () => {
  it('una categoría de ingreso nunca suma, aunque tenga presupuesto', () => {
    const b = budget(30, cat(SUELDO), [lim('2026-12', 100)]);
    expect(lineOf(budgetLines(DEC, [b], DATASET, CARDS, CATEGORIES), b).spentMinor).toBe(0);
  });

  it('una categoría borrada da 0 y va al final; una archivada cuenta igual y va al final', () => {
    const borrada = budget(31, cat('99999999-0000-4000-8000-000000000097'), [lim('2026-12', 100)]);
    const vieja = budget(32, cat(VIEJA), [lim('2026-12', 1_000_000)]);
    const data = [...DATASET, tx('2026-12-08', 900_000, VIEJA)];
    const lines = budgetLines(DEC, [borrada, vieja, B_SUPER], data, CARDS, CATEGORIES);
    expect(lines.map((line) => line.budget)).toStrictEqual([B_SUPER, vieja, borrada]);
    expect(lineOf(lines, borrada).spentMinor).toBe(0);
    expect(lineOf(lines, vieja).spentMinor).toBe(900_000);
  });

  it('una compra con una tarjeta inexistente suma por su fecha', () => {
    const data = [tx('2026-12-28', 100_000, SUPER, { card: 1, cardId: '99999999-0000-4000-8000-000000000099' })];
    expect(lineOf(budgetLines(DEC, [B_SUPER], data, CARDS, CATEGORIES), B_SUPER).spentMinor).toBe(100_000);
  });
});

describe('limitFor y setBudgetAmount', () => {
  const b = budget(40, cat(SUPER), [lim('2026-10', 100), lim('2026-12', 200), lim('2027-03', 300)]);

  it('antes del primero null; en un cambio, el nuevo; entre cambios, el anterior', () => {
    expect(limitFor(b, ym('2026-09'))).toBeNull();
    expect(limitFor(b, ym('2026-10'))).toBe(100);
    expect(limitFor(b, ym('2026-11'))).toBe(100);
    expect(limitFor(b, DEC)).toBe(200);
    expect(limitFor(b, ym('2027-02'))).toBe(200);
    expect(limitFor(b, ym('2027-05'))).toBe(300);
  });

  it('5. en el mismo mes se reemplaza; en un mes nuevo se agrega y el anterior no cambia', () => {
    const dec = setBudgetAmount(B_SUPER, 45_000_000, TODAY);
    expect(dec.limits).toStrictEqual([lim('2026-12', 45_000_000)]);
    const jan = setBudgetAmount(dec, 50_000_000, day('2027-01-05'));
    expect(jan.limits).toStrictEqual([lim('2026-12', 45_000_000), lim('2027-01', 50_000_000)]);
    expect(limitFor(jan, DEC)).toBe(45_000_000);
  });

  it('con el mismo monto vigente no cambia nada', () => {
    expect(setBudgetAmount(B_SUPER, 40_000_000, day('2027-02-01'))).toBe(B_SUPER);
  });

  it('con el reloj atrasado descarta los montos futuros y queda ordenada', () => {
    const next = setBudgetAmount(b, 250, TODAY);
    expect(next.limits).toStrictEqual([lim('2026-10', 100), lim('2026-12', 250)]);
    const back = setBudgetAmount(b, 300, day('2026-11-15'));
    expect(back.limits).toStrictEqual([lim('2026-10', 100), lim('2026-11', 300)]);
  });

  it('conserva las claves desconocidas del presupuesto y del monto que se reemplaza', () => {
    const odd = { ...B_SUPER, extra: 1, limits: [{ ...lim('2026-12', 1), extra: 2 }] } as unknown as Budget;
    const next = setBudgetAmount(odd, 5, TODAY);
    expect(next).toMatchObject({ extra: 1, limits: [{ from: '2026-12', amountMinor: 5, extra: 2 }] });
  });

  it('monto fuera de rango: invalid-amount; con 1.200 montos: budget-full', () => {
    expect(() => setBudgetAmount(B_SUPER, 0, TODAY)).toThrow(ValidationError);
    expect(() => setBudgetAmount(B_SUPER, MAX_AMOUNT_MINOR + 1, TODAY)).toThrow(ValidationError);
    const limits: BudgetLimit[] = [];
    let month: YearMonth | null = ym('2000-01');
    for (let index = 0; index < MAX_BUDGET_LIMITS && month !== null; index += 1) {
      limits.push({ from: month, amountMinor: index + 1 });
      month = shiftMonth(month, 1);
    }
    const full = budget(41, cat(SUPER), limits);
    expect(full.limits.length).toBe(MAX_BUDGET_LIMITS);
    expect(code(() => setBudgetAmount(full, 999_999, day('2100-12-01')))).toBe('budget-full');
  });
});

describe('createBudget', () => {
  it('crea con un monto desde el mes de hoy', () => {
    const b = createBudget('id-1', { scope: cat(SUPER), currency: 'ARS', amountMinor: 100 }, [], CATEGORIES, TODAY);
    expect(b).toStrictEqual({ id: 'id-1', scope: cat(SUPER), currency: 'ARS', limits: [lim('2026-12', 100)] });
    const total = createBudget('id-2', { scope: { kind: 'total' }, currency: 'USD', amountMinor: 100 }, [b], CATEGORIES, TODAY);
    expect(total.scope).toStrictEqual({ kind: 'total' });
  });

  it('cada código de error', () => {
    const input = (scope: Budget['scope'], amountMinor = 100, currency: Currency = 'ARS') => ({ scope, currency, amountMinor });
    expect(code(() => createBudget('x', input(cat(SUELDO)), [], CATEGORIES, TODAY))).toBe('invalid-budget');
    expect(code(() => createBudget('x', input(cat('nada')), [], CATEGORIES, TODAY))).toBe('invalid-budget');
    expect(code(() => createBudget('x', input(cat(VIEJA)), [], CATEGORIES, TODAY))).toBe('archived-category');
    expect(code(() => createBudget('x', input(cat(SUPER), 0), [], CATEGORIES, TODAY))).toBe('invalid-amount');
    expect(code(() => createBudget('x', input(cat(SUPER), 1.5), [], CATEGORIES, TODAY))).toBe('invalid-amount');
    expect(code(() => createBudget('x', input(cat(SUPER)), [B_SUPER], CATEGORIES, TODAY))).toBe('duplicate-budget');
    expect(code(() => createBudget('x', input({ kind: 'total' }), [B_TOTAL], CATEGORIES, TODAY))).toBe('duplicate-budget');
    expect(code(() => createBudget('x', input({ kind: 'nada' } as unknown as Budget['scope']), [], CATEGORIES, TODAY))).toBe(
      'invalid-budget',
    );
    // La misma categoría en la otra moneda sí se puede.
    expect(code(() => createBudget('x', input(cat(SUPER), 100, 'USD'), [B_SUPER], CATEGORIES, TODAY))).toBeUndefined();
  });

  it('assertCanDeleteCategory con un presupuesto da in-use', () => {
    expect(
      code(() => {
        assertCanDeleteCategory(SUPER, [], [], [B_SUPER]);
      }),
    ).toBe('in-use');
    expect(
      code(() => {
        assertCanDeleteCategory(ROPA, [], [], [B_SUPER, B_TOTAL]);
      }),
    ).toBeUndefined();
  });
});

describe('parseBudget', () => {
  it('conserva las claves desconocidas del presupuesto, del scope y de cada monto', () => {
    const raw = {
      id: 'b',
      currency: 'ARS',
      scope: { kind: 'category', categoryId: SUPER, x: 1 },
      limits: [{ from: '2026-11', amountMinor: 5, y: 2 }, { from: '2026-12', amountMinor: 6 }],
      z: 3,
    };
    expect(parseBudget(raw)).toStrictEqual(raw);
    expect(parseBudget({ id: 't', currency: 'USD', scope: { kind: 'total' }, limits: [{ from: '2026-12', amountMinor: 1 }] }).scope).toStrictEqual({
      kind: 'total',
    });
  });

  it('rechaza formas inválidas', () => {
    const ok = { id: 'b', currency: 'ARS', scope: { kind: 'total' }, limits: [{ from: '2026-12', amountMinor: 1 }] };
    const bad: unknown[] = [
      null,
      { ...ok, limits: [] },
      { ...ok, limits: 'x' },
      { ...ok, limits: [{ from: '2026-12', amountMinor: 1 }, { from: '2026-11', amountMinor: 1 }] },
      { ...ok, limits: [{ from: '2026-12', amountMinor: 1 }, { from: '2026-12', amountMinor: 2 }] },
      { ...ok, limits: [{ from: '2026-13', amountMinor: 1 }] },
      { ...ok, limits: [{ from: '2026-12', amountMinor: 0 }] },
      { ...ok, scope: { kind: 'otra' } },
      { ...ok, scope: { kind: 'category' } },
      { ...ok, currency: 'EUR' },
      { ...ok, id: 3 },
    ];
    for (const value of bad) expect(() => parseBudget(value)).toThrow(InvalidEntityError);
  });
});

describe('budgetAlert', () => {
  const budgets = [B_SUPER, B_TOTAL];

  it('2. una compra después del cierre cuenta en el mes que viene', () => {
    const saved = tx('2026-12-28', 3_000_000, SUPER, { card: 1 });
    const alert = budgetAlert(saved, budgets, [...DATASET, saved], CARDS, CATEGORIES);
    expect(alert?.month).toBe(JAN);
    expect(alert?.lines.map((line) => line.budget)).toStrictEqual([B_SUPER, B_TOTAL]);
    expect(alert?.lines[0]?.spentMinor).toBe(3_000_000);
    expect(alert?.lines[0]?.percent).toBe(7);
    expect(alert?.crossed).toBe(false);
  });

  it('en cuotas después del cierre, cuenta la primera cuota en el mes siguiente', () => {
    const saved = tx('2026-12-27', 3_000_000, SUPER, { card: 3 });
    const alert = budgetAlert(saved, [B_SUPER], [saved], CARDS, CATEGORIES);
    expect(alert?.month).toBe(JAN);
    expect(alert?.lines[0]?.spentMinor).toBe(1_000_000);
    expect(alert?.lines[0]?.installmentsMinor).toBe(1_000_000);
  });

  it('crossed al pasar del 79 % al 80 % y del 99 % al 100 %', () => {
    const b = budget(50, cat(SUPER), [lim('2026-12', 10_000_000)]);
    const base = tx('2026-12-02', 7_900_000, SUPER);
    const step = tx('2026-12-03', 100_000, SUPER);
    expect(budgetAlert(step, [b], [base, step], CARDS, CATEGORIES)?.crossed).toBe(true);
    const base2 = tx('2026-12-02', 9_900_000, SUPER);
    expect(budgetAlert(step, [b], [base2, step], CARDS, CATEGORIES)?.crossed).toBe(true);
    const base3 = tx('2026-12-02', 8_000_000, SUPER);
    expect(budgetAlert(step, [b], [base3, step], CARDS, CATEGORIES)?.crossed).toBe(false);
  });

  it('un ingreso, un gasto en dólares sin tope en dólares, o sin topes: null', () => {
    const income = tx('2026-12-02', 100, SUELDO);
    expect(budgetAlert(income, budgets, [income], CARDS, CATEGORIES)).toBeNull();
    const usd = tx('2026-12-02', 100, SUPER, { currency: 'USD', card: 1 });
    expect(budgetAlert(usd, budgets, [usd], CARDS, CATEGORIES)).toBeNull();
    const ropa = tx('2026-12-02', 100, ROPA);
    expect(budgetAlert(ropa, [B_SUPER], [ropa], CARDS, CATEGORIES)).toBeNull();
  });

  it('un gasto de una categoría sin tope toca el total', () => {
    const ropa = tx('2026-12-02', 100, ROPA);
    expect(budgetAlert(ropa, budgets, [ropa], CARDS, CATEGORIES)?.lines.map((line) => line.budget)).toStrictEqual([B_TOTAL]);
  });

  it('flowMonthOf: con cuenta su mes, con tarjeta el de su primer cargo, sin resumen null', () => {
    expect(flowMonthOf(tx('2026-12-28', 1, SUPER), CARDS)).toBe(DEC);
    expect(flowMonthOf(tx('2026-12-28', 1, SUPER, { card: 1 }), CARDS)).toBe(JAN);
    expect(flowMonthOf(tx('2100-12-28', 1, SUPER, { card: 1 }), CARDS)).toBeNull();
  });
});

describe('8. cambio de mes en Buenos Aires', () => {
  it('el 31/12 a las 23:59 es diciembre; a las 00:00 del 1/01, enero', () => {
    expect(todayIn(new Date('2027-01-01T02:59:00Z')).slice(0, 7)).toBe('2026-12');
    expect(todayIn(new Date('2027-01-01T03:00:00Z')).slice(0, 7)).toBe('2027-01');
  });
});

describe('categoryLimitsSum', () => {
  it('suma solo los topes por categoría vigentes de esa moneda', () => {
    const usd = budget(60, cat(ROPA), [lim('2026-12', 7)], 'USD');
    expect(categoryLimitsSum([B_SUPER, B_ROPA, B_TOTAL, usd], 'ARS', DEC)).toBe(45_000_000);
    expect(categoryLimitsSum([B_SUPER], 'ARS', NOV)).toBe(0);
  });
});
