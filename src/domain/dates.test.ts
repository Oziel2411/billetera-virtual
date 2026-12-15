import { describe, expect, it } from 'vitest';
import { InvalidDateError, addDays, clampDay, compareDates, dateIn, formatDayLabel, formatMonthLabel, lastDayOfMonth, monthOf, monthsBetween, parseLocalDate, shiftMonth, todayIn } from './index';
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

describe('días del mes', () => {
  const ym = (text: string): YearMonth => monthOf(parseLocalDate(`${text}-01`));

  it('lastDayOfMonth: febrero común y bisiesto, meses de 30 y de 31', () => {
    expect(lastDayOfMonth(ym('2026-02'))).toBe(28);
    expect(lastDayOfMonth(ym('2028-02'))).toBe(29);
    expect(lastDayOfMonth(ym('2026-04'))).toBe(30);
    expect(lastDayOfMonth(ym('2026-12'))).toBe(31);
  });

  it('clampDay lleva el día al largo del mes', () => {
    expect(clampDay(ym('2026-02'), 31)).toBe(28);
    expect(clampDay(ym('2028-02'), 30)).toBe(29);
    expect(clampDay(ym('2026-06'), 31)).toBe(30);
    expect(clampDay(ym('2026-06'), 15)).toBe(15);
  });

  it('dateIn arma la fecha ajustada, o null fuera de rango', () => {
    expect(dateIn(ym('2026-02'), 31)).toBe('2026-02-28');
    expect(dateIn(ym('2026-12'), 5)).toBe('2026-12-05');
    expect(dateIn('1999-12' as YearMonth, 5)).toBeNull();
  });

  it('addDays cruza meses y años, y devuelve null fuera de 2000–2100', () => {
    expect(addDays(parseLocalDate('2026-12-31'), 1)).toBe('2027-01-01');
    expect(addDays(parseLocalDate('2026-03-01'), -1)).toBe('2026-02-28');
    expect(addDays(parseLocalDate('2028-02-28'), 1)).toBe('2028-02-29');
    expect(addDays(parseLocalDate('2026-12-01'), 31)).toBe('2027-01-01');
    expect(addDays(parseLocalDate('2100-12-31'), 1)).toBeNull();
    expect(addDays(parseLocalDate('2000-01-01'), -1)).toBeNull();
    expect(addDays(parseLocalDate('2026-12-01'), 1.5)).toBeNull();
  });

  it('compareDates', () => {
    expect(compareDates(parseLocalDate('2026-12-01'), parseLocalDate('2026-12-02'))).toBeLessThan(0);
    expect(compareDates(parseLocalDate('2026-12-02'), parseLocalDate('2026-12-02'))).toBe(0);
    expect(compareDates(parseLocalDate('2027-01-01'), parseLocalDate('2026-12-02'))).toBeGreaterThan(0);
  });
});

describe('monthsBetween', () => {
  const m = (text: string): YearMonth => text as YearMonth;
  it('hacia adelante, hacia atrás, el mismo mes y entre años', () => {
    expect(monthsBetween(m('2026-12'), m('2027-06'))).toBe(6);
    expect(monthsBetween(m('2027-06'), m('2026-12'))).toBe(-6);
    expect(monthsBetween(m('2026-12'), m('2026-12'))).toBe(0);
    expect(monthsBetween(m('2000-01'), m('2100-12'))).toBe(1211);
  });
});

