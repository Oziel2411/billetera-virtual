import { describe, expect, it } from 'vitest';
import { InvalidDateError, monthOf, parseLocalDate, todayIn } from './index';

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
