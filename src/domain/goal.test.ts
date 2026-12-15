// Objetivos de ahorro (docs/PLAN-F6.md §2): ejemplos y casos borde. Datos inventados.
import { describe, expect, it } from 'vitest';
import { parseLocalDate, todayIn } from './dates';
import type { YearMonth } from './dates';
import { ValidationError } from './errors';
import type { ValidationCode } from './errors';
import {
  MAX_GOAL_MOVEMENTS,
  addMovement,
  archiveGoal,
  compareGoals,
  createGoal,
  goalProgress,
  initialDepositDate,
  monthlyNeeded,
  parseGoal,
  removeMovement,
  savedByCurrency,
  unarchiveGoal,
  updateGoal,
} from './goal';
import type { Goal, GoalMovement, GoalMovementKind } from './goal';
import { MAX_AMOUNT_MINOR } from './money';
import { InvalidEntityError } from './validation';

const TODAY = todayIn(new Date('2026-12-15T15:00:00Z'));

let seq = 0;
function mov(kind: GoalMovementKind, amountMinor: number, date: string, note = ''): GoalMovement {
  seq += 1;
  return { id: `99999999-0000-4000-8000-${String(seq).padStart(12, '0')}`, kind, date: parseLocalDate(date), amountMinor, note };
}

function goal(targetMinor: number, deadline: string | undefined, movements: GoalMovement[] = []): Goal {
  return {
    id: '99999999-0000-4000-8000-000000000999',
    name: 'Objetivo inventado',
    currency: 'ARS',
    targetMinor,
    ...(deadline === undefined ? {} : { deadline: deadline as YearMonth }),
    archived: false,
    movements,
  };
}

function codeOf(run: () => unknown): ValidationCode | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof ValidationError) return error.code;
    throw error;
  }
  return undefined;
}

const $ = (pesos: number): number => pesos * 100;

describe('monthlyNeeded', () => {
  it('hacia arriba, a unidades enteras, sin pasar de lo que falta', () => {
    expect(monthlyNeeded($(700_000), 7)).toBe($(100_000));
    expect(monthlyNeeded($(1_000_000), 7)).toBe($(142_858));
    expect(monthlyNeeded($(500_000), 6)).toBe($(83_334));
    expect(monthlyNeeded(1, 7)).toBe(1); // $ 0,01: el tope, no $ 1
    expect(monthlyNeeded(10_000_050, 1)).toBe(10_000_050); // un mes: lo que falta, exacto
    expect(monthlyNeeded(0, 3)).toBe(0);
  });

  it('aportando la cifra todos los meses se llega', () => {
    for (const [remaining, months] of [[$(1_000_000), 7], [123_456_789, 13], [MAX_AMOUNT_MINOR, 889], [99, 4]] as const) {
      expect(monthlyNeeded(remaining, months) * months).toBeGreaterThanOrEqual(remaining);
    }
  });

  it('meses inválidos lanzan RangeError', () => {
    expect(() => monthlyNeeded(100, 0)).toThrow(RangeError);
    expect(() => monthlyNeeded(1.5, 2)).toThrow(RangeError);
  });
});

describe('goalProgress: los ejemplos del plan (hoy, 15/12/2026)', () => {
  it('1. normal: $ 700.000 para junio 2027, sin nada antes', () => {
    const empty = goalProgress(goal($(700_000), '2027-06'), TODAY);
    expect(empty).toStrictEqual({
      savedMinor: 0,
      remainingMinor: $(700_000),
      percent: 0,
      thisMonthMinor: 0,
      status: 'active',
      monthsLeft: 7,
      monthlyMinor: $(100_000),
    });
    // El 15/12 aportás los $ 100.000: la cifra del mes no cambia y "este mes" ya está.
    const after = goalProgress(goal($(700_000), '2027-06', [mov('deposit', $(100_000), '2026-12-10')]), TODAY);
    expect(after).toMatchObject({ monthlyMinor: $(100_000), thisMonthMinor: $(100_000), percent: 14 });
    // En enero: $ 600.000 en 6 meses.
    const january = goalProgress(goal($(700_000), '2027-06', [mov('deposit', $(100_000), '2026-12-10')]), parseLocalDate('2027-01-05'));
    expect(january).toMatchObject({ monthsLeft: 6, monthlyMinor: $(100_000), thisMonthMinor: 0 });
  });

  it('2. redondeo: $ 1.000.000 en 7 meses da $ 142.858', () => {
    expect(goalProgress(goal($(1_000_000), '2027-06'), TODAY).monthlyMinor).toBe($(142_858));
  });

  it('3. aportaste de más en diciembre: en enero, $ 83.334', () => {
    const g = goal($(700_000), '2027-06', [mov('deposit', $(200_000), '2026-12-01')]);
    expect(goalProgress(g, parseLocalDate('2027-01-01')).monthlyMinor).toBe($(83_334));
  });

  it('4. la fecha es este mes: lo que falta, exacto', () => {
    const g = goal($(1_000_000), '2026-12', [mov('deposit', 89_999_950, '2026-11-30')]);
    expect(goalProgress(g, TODAY)).toMatchObject({ monthsLeft: 1, monthlyMinor: 10_000_050 });
  });

  it('5. vencido: sin aporte mensual', () => {
    const g = goal($(100_000), '2026-11', [mov('deposit', $(50_000), '2026-10-01')]);
    expect(goalProgress(g, TODAY)).toMatchObject({ status: 'overdue', remainingMinor: $(50_000), monthsLeft: null, monthlyMinor: null });
  });

  it('6. cumplido antes y retiro este mes: el mensual sale de lo que falta hoy', () => {
    const g = goal($(1_000_000), '2027-06', [mov('deposit', $(1_000_000), '2026-11-01'), mov('withdrawal', $(100_000), '2026-12-10')]);
    expect(goalProgress(g, TODAY)).toMatchObject({
      status: 'active',
      remainingMinor: $(100_000),
      monthlyMinor: $(14_286),
      thisMonthMinor: -$(100_000),
    });
  });

  it('7. cambio de mes en Buenos Aires: 23:59 del 30/11 sigue siendo noviembre', () => {
    const g = goal($(800_000), '2027-06');
    expect(goalProgress(g, todayIn(new Date('2026-12-01T02:59:00Z'))).monthsLeft).toBe(8);
    expect(goalProgress(g, todayIn(new Date('2026-12-01T03:00:00Z'))).monthsLeft).toBe(7);
  });

  it('8. sin fecha: % y lo que falta, sin mensual', () => {
    const g = goal($(1_000_000), undefined, [mov('deposit', $(300_000), '2026-10-01')]);
    expect(goalProgress(g, TODAY)).toMatchObject({ status: 'no-deadline', percent: 30, remainingMinor: $(700_000), monthlyMinor: null });
  });

  it('9. monto por debajo de lo ahorrado: cumplido, con el % por encima de 100', () => {
    const g = goal($(500_000), '2027-06', [mov('deposit', $(600_000), '2026-10-01')]);
    expect(goalProgress(g, TODAY)).toMatchObject({ status: 'done', remainingMinor: 0, percent: 120, savedMinor: $(600_000) });
  });
});

describe('goalProgress: casos borde', () => {
  it('el % es hacia abajo: 99, no 100, hasta cumplirlo', () => {
    expect(goalProgress(goal(1_000_000, undefined, [mov('deposit', 999_999, '2026-12-01')]), TODAY)).toMatchObject({
      percent: 99,
      status: 'no-deadline',
    });
    expect(goalProgress(goal(1_000_000, undefined, [mov('deposit', 1, '2026-12-01')]), TODAY).percent).toBe(0);
  });

  it('cumplido gana sobre vencido y sin fecha', () => {
    expect(goalProgress(goal(100, '2026-01', [mov('deposit', 100, '2026-01-01')]), TODAY).status).toBe('done');
    expect(goalProgress(goal(100, undefined, [mov('deposit', 100, '2026-01-01')]), TODAY).status).toBe('done');
  });

  it('plazo largo: hasta 2100-12 no desborda', () => {
    expect(goalProgress(goal(MAX_AMOUNT_MINOR, '2100-12'), TODAY)).toMatchObject({ monthsLeft: 889, status: 'active' });
  });

  it('una suma que se sale de los enteros seguros lanza RangeError', () => {
    const huge = Array.from({ length: 1000 }, () => mov('deposit', MAX_AMOUNT_MINOR, '2026-12-01'));
    expect(() => goalProgress(goal(MAX_AMOUNT_MINOR, undefined, huge), TODAY)).toThrow(RangeError);
  });

  it('savedByCurrency nunca mezcla monedas', () => {
    const ars = goal($(100), undefined, [mov('deposit', $(50), '2026-12-01')]);
    const usd: Goal = { ...goal(10_000, undefined, [mov('deposit', 3_000, '2026-12-01'), mov('withdrawal', 1_000, '2026-12-02')]), currency: 'USD' };
    expect(savedByCurrency([ars, usd])).toStrictEqual({ ARS: $(50), USD: 2_000 });
  });
});

describe('reglas de negocio', () => {
  const input = { name: '  Viaje  ', currency: 'ARS' as const, targetMinor: $(700_000), deadline: '2027-06' };

  it('crear: nombre normalizado, fecha desde este mes, monto válido', () => {
    expect(createGoal('g1', input, [], TODAY)).toStrictEqual({
      id: 'g1',
      name: 'Viaje',
      currency: 'ARS',
      targetMinor: $(700_000),
      deadline: '2027-06',
      archived: false,
      movements: [],
    });
    expect(createGoal('g1', { ...input, deadline: '2026-12' }, [], TODAY).deadline).toBe('2026-12');
    expect(createGoal('g1', { ...input, deadline: null }, [], TODAY)).not.toHaveProperty('deadline');
    expect(codeOf(() => createGoal('g1', { ...input, deadline: '2026-11' }, [], TODAY))).toBe('invalid-goal');
    expect(codeOf(() => createGoal('g1', { ...input, deadline: '2027-13' }, [], TODAY))).toBe('invalid-goal');
    expect(codeOf(() => createGoal('g1', { ...input, targetMinor: 0 }, [], TODAY))).toBe('invalid-amount');
    expect(codeOf(() => createGoal('g1', { ...input, targetMinor: MAX_AMOUNT_MINOR + 1 }, [], TODAY))).toBe('invalid-amount');
    expect(codeOf(() => createGoal('g1', { ...input, name: ' ' }, [], TODAY))).toBe('name-required');
  });

  it('nombre repetido: solo choca con los activos', () => {
    const existing = createGoal('g1', input, [], TODAY);
    expect(codeOf(() => createGoal('g2', { ...input, name: 'VIAJE' }, [existing], TODAY))).toBe('duplicate-name');
    expect(createGoal('g2', input, [archiveGoal(existing)], TODAY).name).toBe('Viaje');
    const other = createGoal('g2', input, [archiveGoal(existing)], TODAY);
    expect(codeOf(() => unarchiveGoal(archiveGoal(existing), [archiveGoal(existing), other]))).toBe('duplicate-name');
  });

  it('editar: la fecha vencida se conserva si no cambia; la moneda, solo sin movimientos', () => {
    const overdue = goal($(100_000), '2026-10', [mov('deposit', $(10_000), '2026-09-01')]);
    const renamed = updateGoal(overdue, { name: 'Otro', currency: 'ARS', targetMinor: $(100_000), deadline: '2026-10' }, [overdue], TODAY);
    expect(renamed).toMatchObject({ name: 'Otro', deadline: '2026-10' });
    expect(
      codeOf(() => updateGoal(overdue, { name: 'Otro', currency: 'ARS', targetMinor: $(100_000), deadline: '2026-11' }, [overdue], TODAY)),
    ).toBe('invalid-goal');
    expect(
      codeOf(() => updateGoal(overdue, { name: 'Otro', currency: 'USD', targetMinor: $(100_000), deadline: '2026-10' }, [overdue], TODAY)),
    ).toBe('invalid-goal');
    const empty = goal($(100_000), '2027-01');
    expect(updateGoal(empty, { name: 'Otro', currency: 'USD', targetMinor: 1_000, deadline: null }, [empty], TODAY)).toStrictEqual({
      ...goal($(100_000), undefined),
      name: 'Otro',
      currency: 'USD',
      targetMinor: 1_000,
    });
  });

  it('aportar y retirar: montos, fecha hasta hoy, nota, tope y saldo', () => {
    const g = goal($(100_000), '2027-06');
    const deposit = { kind: 'deposit' as const, amountMinor: $(100), date: '2026-12-15', note: '  nota  ' };
    expect(addMovement(g, 'm1', deposit, TODAY).movements).toStrictEqual([
      { id: 'm1', kind: 'deposit', amountMinor: $(100), date: '2026-12-15', note: 'nota' },
    ]);
    expect(codeOf(() => addMovement(g, 'm1', { ...deposit, date: '2026-12-16' }, TODAY))).toBe('invalid-date');
    expect(codeOf(() => addMovement(g, 'm1', { ...deposit, date: '2026-02-30' }, TODAY))).toBe('invalid-date');
    expect(codeOf(() => addMovement(g, 'm1', { ...deposit, amountMinor: 0 }, TODAY))).toBe('invalid-amount');
    expect(codeOf(() => addMovement(g, 'm1', { ...deposit, note: 'x'.repeat(201) }, TODAY))).toBe('note-too-long');
    expect(codeOf(() => addMovement(g, 'm1', { ...deposit, kind: 'withdrawal' }, TODAY))).toBe('goal-overdrawn');
    expect(codeOf(() => addMovement(archiveGoal(g), 'm1', deposit, TODAY))).toBe('archived-goal');
    const full = goal($(100_000), undefined, Array.from({ length: MAX_GOAL_MOVEMENTS }, () => mov('deposit', 1, '2026-12-01')));
    expect(codeOf(() => addMovement(full, 'm1', deposit, TODAY))).toBe('goal-full');
    const nearMax = goal($(100_000), undefined, [mov('deposit', MAX_AMOUNT_MINOR, '2026-12-01')]);
    expect(codeOf(() => addMovement(nearMax, 'm1', { ...deposit, amountMinor: 1 }, TODAY))).toBe('invalid-amount');
  });

  it('el saldo nunca es negativo en ninguna fecha: un retiro no puede ser anterior a los aportes que lo cubren', () => {
    const g = goal($(100), '2026-12', [mov('deposit', $(100), '2026-12-10')]);
    expect(codeOf(() => addMovement(g, 'm1', { kind: 'withdrawal', amountMinor: $(50), date: '2026-11-01', note: '' }, TODAY))).toBe(
      'goal-overdrawn',
    );
    // En el mismo día, los aportes van primero.
    expect(addMovement(g, 'm1', { kind: 'withdrawal', amountMinor: $(100), date: '2026-12-10', note: '' }, TODAY).movements).toHaveLength(2);
  });

  it('borrar un movimiento: not-found, y goal-overdrawn si deja un retiro sin cubrir', () => {
    const deposit = mov('deposit', $(100), '2026-12-01');
    const withdrawal = mov('withdrawal', $(60), '2026-12-02');
    const g = goal($(1_000), undefined, [deposit, withdrawal]);
    expect(codeOf(() => removeMovement(g, deposit.id))).toBe('goal-overdrawn');
    expect(codeOf(() => removeMovement(g, 'no-existe'))).toBe('not-found');
    expect(removeMovement(g, withdrawal.id).movements).toStrictEqual([deposit]);
  });

  it('el aporte de "Ya tenés ahorrado" va el último día del mes anterior', () => {
    expect(initialDepositDate(TODAY)).toBe('2026-11-30');
    expect(initialDepositDate(parseLocalDate('2027-03-01'))).toBe('2027-02-28');
    expect(initialDepositDate(parseLocalDate('2027-01-31'))).toBe('2026-12-31');
  });

  it('el orden de la lista: por fecha, los sin fecha al final, después por nombre', () => {
    const a = { ...goal(1, '2027-06'), id: 'a', name: 'Zeta' };
    const b = { ...goal(1, '2027-01'), id: 'b', name: 'Beta' };
    const c = { ...goal(1, undefined), id: 'c', name: 'Alfa' };
    const d = { ...goal(1, '2027-06'), id: 'd', name: 'Árbol' };
    expect([a, b, c, d].sort(compareGoals).map((g) => g.id)).toStrictEqual(['b', 'd', 'a', 'c']);
  });
});

describe('parseGoal', () => {
  const stored = {
    id: 'g1',
    name: 'Viaje',
    currency: 'USD',
    targetMinor: 100_000,
    deadline: '2027-06',
    archived: false,
    movements: [{ id: 'm1', kind: 'deposit', date: '2026-12-01', amountMinor: 1_000, note: '', futuroMov: 1 }],
    futuro: { x: 1 },
  };

  it('conserva las claves desconocidas, del objetivo y de cada movimiento', () => {
    expect(parseGoal(stored)).toStrictEqual(stored);
    const noDeadline = Object.fromEntries(Object.entries(stored).filter(([field]) => field !== 'deadline'));
    expect(parseGoal(noDeadline)).toStrictEqual(noDeadline);
  });

  it('no revalida reglas de negocio: un objetivo vencido o pasado del monto se lee igual', () => {
    expect(parseGoal({ ...stored, deadline: '2001-01', targetMinor: 1 }).deadline).toBe('2001-01');
  });

  it('rechaza formas inválidas', () => {
    const bad: unknown[] = [
      null,
      [],
      { ...stored, movements: {} },
      { ...stored, deadline: null },
      { ...stored, deadline: '2027-6' },
      { ...stored, currency: 'EUR' },
      { ...stored, targetMinor: 0 },
      { ...stored, archived: 'no' },
      { ...stored, name: 5 },
      { ...stored, movements: [{ ...stored.movements[0], kind: 'otro' }] },
      { ...stored, movements: [{ ...stored.movements[0], amountMinor: 1.5 }] },
      { ...stored, movements: [{ ...stored.movements[0], date: '2026-02-30' }] },
      { ...stored, movements: [stored.movements[0], stored.movements[0]] },
    ];
    for (const value of bad) expect(() => parseGoal(value)).toThrow(InvalidEntityError);
  });
});
