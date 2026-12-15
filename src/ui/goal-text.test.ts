// Textos de los objetivos (docs/PLAN-F6.md §5). Datos inventados.
import { describe, expect, it } from 'vitest';
import { goalProgress, parseLocalDate, todayIn } from '../domain';
import type { Goal, GoalMovement, YearMonth } from '../domain';
import { amountsText, movementText, movementsNewestFirst, statusLines, thisMonthText, totalsText, yearForMonth, yearOptions } from './goal-text';

/** Intl separa el símbolo con un espacio duro: los tests comparan con uno común. */
const sp = (text: string | null): string | null => (text === null ? null : text.replace(/\s/g, ' '));
const spAll = (texts: string[]): (string | null)[] => texts.map(sp);

const TODAY = todayIn(new Date('2026-12-15T15:00:00Z'));

function mov(id: string, kind: GoalMovement['kind'], amountMinor: number, date: string, note = ''): GoalMovement {
  return { id, kind, amountMinor, date: parseLocalDate(date), note };
}

function goal(targetMinor: number, deadline: string | undefined, movements: GoalMovement[] = []): Goal {
  return {
    id: '99999999-0000-4000-8000-000000000001',
    name: 'Viaje inventado',
    currency: 'ARS',
    targetMinor,
    ...(deadline === undefined ? {} : { deadline: deadline as YearMonth }),
    archived: false,
    movements,
  };
}

const lines = (g: Goal): (string | null)[] => spAll(statusLines(g, goalProgress(g, TODAY)));

describe('textos de los objetivos', () => {
  it('activo: el mensual, los meses y "este mes"', () => {
    const g = goal(70_000_000, '2027-06');
    expect(lines(g)).toStrictEqual(['Para junio 2027 · $ 100.000,00 por mes (7 meses)', 'Este mes: $ 0,00 de $ 100.000,00']);
    const paid = goal(70_000_000, '2027-06', [mov('m1', 'deposit', 10_000_000, '2026-12-10')]);
    expect(lines(paid)[1]).toBe('Este mes, listo.');
    expect(sp(amountsText(paid, goalProgress(paid, TODAY)))).toBe('$ 100.000,00 de $ 700.000,00 · 14 %');
  });

  it('la fecha es este mes', () => {
    expect(lines(goal(10_000_000, '2026-12'))[0]).toBe('Para diciembre 2026 · $ 100.000,00 este mes');
  });

  it('retiro este mes', () => {
    const g = goal(10_000_000, '2027-06', [mov('m1', 'deposit', 5_000_000, '2026-11-01'), mov('m2', 'withdrawal', 1_000_000, '2026-12-01')]);
    expect(sp(thisMonthText(goalProgress(g, TODAY), 'ARS'))).toBe('Este mes retiraste $ 10.000,00.');
  });

  it('vencido, sin fecha y cumplido', () => {
    expect(lines(goal(10_000_000, '2026-11'))).toStrictEqual(['Venció en noviembre 2026 · faltan $ 100.000,00']);
    expect(lines(goal(10_000_000, undefined))).toStrictEqual(['Sin fecha · faltan $ 100.000,00']);
    expect(lines(goal(10_000_000, '2027-06', [mov('m1', 'deposit', 12_000_000, '2026-11-01')]))).toStrictEqual([
      '¡Llegaste!',
      'Tenés $ 20.000,00 de más.',
    ]);
    expect(lines(goal(10_000_000, undefined, [mov('m1', 'deposit', 10_000_000, '2026-11-01')]))).toStrictEqual(['¡Llegaste!']);
  });

  it('menos de 1 %', () => {
    const g = goal(10_000_000, undefined, [mov('m1', 'deposit', 100, '2026-12-01')]);
    expect(sp(amountsText(g, goalProgress(g, TODAY)))).toBe('$ 1,00 de $ 100.000,00 · menos de 1 %');
  });

  it('totales por moneda, nunca sumados', () => {
    expect(sp(totalsText({ ARS: 35_000_000, USD: 120_000 }, new Set(['ARS', 'USD'] as const)))).toBe(
      'En objetivos: $ 350.000,00 · US$ 1.200,00',
    );
    expect(sp(totalsText({ ARS: 0, USD: 120_000 }, new Set(['USD'] as const)))).toBe('En objetivos: US$ 1.200,00');
    expect(sp(totalsText({ ARS: 0, USD: 0 }, new Set()))).toBeNull();
  });

  it('movimientos: texto y orden, los más nuevos primero', () => {
    const a = mov('a', 'deposit', 10_000_000, '2026-12-14', 'aguinaldo');
    const b = mov('b', 'withdrawal', 1_000_000, '2026-12-14');
    const c = mov('c', 'deposit', 1_000_000, '2026-11-30');
    expect(sp(movementText(a, 'ARS'))).toBe('Aporte · lun 14 dic · $ 100.000,00 · aguinaldo');
    expect(sp(movementText(b, 'ARS'))).toBe('Retiro · lun 14 dic · $ 10.000,00');
    expect(movementsNewestFirst([c, a, b]).map((m) => m.id)).toStrictEqual(['b', 'a', 'c']);
  });

  it('años del selector: 31 desde el actual, y el de la fecha guardada si es anterior', () => {
    expect(yearOptions(2026, null)).toHaveLength(31);
    expect(yearOptions(2026, null)[0]).toBe(2026);
    expect(yearOptions(2026, 2025)[0]).toBe(2025);
    expect(yearOptions(2090, null).at(-1)).toBe(2100);
  });
});

describe('yearForMonth', () => {
  it('pasa al año que viene si el mes ya pasó en el año actual', () => {
    expect(yearForMonth(3, 2026, '2026-12-15')).toBe(2027);
    expect(yearForMonth(11, 2026, '2026-12-15')).toBe(2027);
  });
  it('deja el año si el mes es el actual o posterior, o si ya eligió otro año', () => {
    expect(yearForMonth(12, 2026, '2026-12-15')).toBe(2026);
    expect(yearForMonth(3, 2028, '2026-12-15')).toBe(2028);
    expect(yearForMonth(0, 2026, '2026-12-15')).toBe(2026);
  });
});
