import { describe, expect, it } from 'vitest';
import { InvalidDateError, formatDayLabel, formatMonthLabel, monthOf, parseLocalDate, shiftMonth, todayIn } from './index';
import type { YearMonth } from './index';

describe('dates', () => {
  it('todayIn usa Buenos Aires: 02:30Z del 1/12 todavía es el 30/11', () => {
    expect(todayIn(new Date('2026-12-01T02:30:00Z'))).toBe('2026-11-30');
    expect(todayIn(new Date('2026-12-01T03:00:00Z'))).toBe('2026-12-01');
  });

  it('parseLocalDate valida fechas reales', () => {
    expect(parseLocalDate('2028-02-29')).toBe('2028-02-29');
    for (const bad of ['2026-02-29', '2026-13-01', '2026-1-5', '2026-04-31', '1999-12-31', '2101-01-01', '', '2026-04-31T00:00']) {
      expect(() => parseLocalDate(bad)).toThrow(InvalidDateError);
    }
  });

  it('monthOf', () => {
    expect(monthOf(parseLocalDate('2026-11-30'))).toBe('2026-11');
  });
});

describe('shiftMonth y etiquetas', () => {
  const ym = (text: string): YearMonth => {
    const value = shiftMonth(monthOf(parseLocalDate(`${text}-01`)), 0);
    if (value === null) throw new Error('mes de prueba inválido');
    return value;
  };

  it('shiftMonth desplaza y respeta los límites', () => {
    expect(shiftMonth(ym('2026-12'), 1)).toBe('2027-01');
    expect(shiftMonth(ym('2026-01'), -1)).toBe('2025-12');
    expect(shiftMonth(ym('2026-06'), 12)).toBe('2027-06');
    expect(shiftMonth(ym('2026-06'), -12)).toBe('2025-06');
    expect(shiftMonth(ym('2100-12'), 1)).toBeNull();
    expect(shiftMonth(ym('2000-01'), -1)).toBeNull();
    expect(shiftMonth(ym('2026-06'), 1.5)).toBeNull();
    expect(shiftMonth(ym('2026-06'), Number.NaN)).toBeNull();
  });

  it('formatDayLabel', () => {
    expect(formatDayLabel(parseLocalDate('2026-12-01'))).toBe('mar 1 dic');
    expect(formatDayLabel(parseLocalDate('2024-02-29'))).toBe('jue 29 feb');
    expect(formatDayLabel(parseLocalDate('2000-01-01'))).toBe('sáb 1 ene');
    expect(formatDayLabel(parseLocalDate('2100-12-31'))).toBe('vie 31 dic');
  });

  it('formatMonthLabel', () => {
    expect(formatMonthLabel(ym('2026-12'))).toBe('diciembre 2026');
  });
});
