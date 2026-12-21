// Orden de una tarjeta en Tarjetas (datos inventados).
import { describe, expect, it } from 'vitest';
import type { LocalDate, YearMonth } from '../domain';
import { periodToPay, statementStatus } from './card-overview';
import type { StatementSummary } from './card-overview';

const TODAY = '2026-12-21' as LocalDate;
const OPEN = '2026-12' as YearMonth;

function summary(period: string, due: string | null, debt: number, balance: number, usd = 0): StatementSummary {
  return {
    period: period as YearMonth,
    due: due as LocalDate | null,
    debt: { ARS: debt, USD: usd },
    balance: { ARS: balance, USD: usd },
  };
}

describe('statementStatus', () => {
  it('el siguiente y el que está en curso', () => {
    expect(statementStatus(summary('2027-01', '2027-02-10', 100, 100), OPEN, TODAY)).toBe('next');
    expect(statementStatus(summary('2026-12', '2027-01-08', 100, 100), OPEN, TODAY)).toBe('open');
  });

  it('un cerrado con saldo: vencido si ya pasó el vencimiento, si no a pagar', () => {
    expect(statementStatus(summary('2026-11', '2026-12-04', 100, 100), OPEN, TODAY)).toBe('overdue');
    expect(statementStatus(summary('2026-11', '2026-12-28', 100, 100), OPEN, TODAY)).toBe('unpaid');
    expect(statementStatus(summary('2026-11', '2026-12-04', 0, 0, 2000), OPEN, TODAY)).toBe('overdue');
  });

  it('un cerrado sin saldo: pagado si tenía cargos, si no sin cargos', () => {
    expect(statementStatus(summary('2026-10', '2026-11-11', 100, 0), OPEN, TODAY)).toBe('paid');
    expect(statementStatus(summary('2026-10', '2026-11-11', 100, -5), OPEN, TODAY)).toBe('paid');
    expect(statementStatus(summary('2026-10', '2026-11-11', 0, 0), OPEN, TODAY)).toBe('empty');
  });
});

describe('periodToPay', () => {
  it('el cerrado más viejo con saldo', () => {
    const list = [summary('2026-10', null, 100, 50), summary('2026-11', null, 100, 100), summary('2026-12', null, 9, 9)];
    expect(periodToPay(list, OPEN)).toBe('2026-10');
  });

  it('sin cerrados con saldo, el que está en curso', () => {
    const list = [summary('2026-10', null, 100, 0), summary('2026-11', null, 0, 0), summary('2026-12', null, 9, 9)];
    expect(periodToPay(list, OPEN)).toBe('2026-12');
  });
});
