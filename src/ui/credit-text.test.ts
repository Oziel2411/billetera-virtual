// Textos de los créditos (docs/PLAN-F11.md §6, test 8). Datos inventados.
import { describe, expect, it } from 'vitest';
import { ValidationError, formatMoney, parseLocalDate } from '../domain';
import type { CreditInstallment, CreditStatus } from '../domain';
import {
  creditProgressText,
  financialCostText,
  fullDate,
  installmentStateText,
  installmentsRangeText,
  savingText,
  scheduleText,
} from './credit-text';
import { creditErrorMessage } from './error-messages';

const d = parseLocalDate;
const ars = (minor: number): string => formatMoney({ amountMinor: minor, currency: 'ARS' });
const item = (extra: Partial<CreditInstallment> = {}): CreditInstallment => ({ number: 3, due: d('2027-03-15'), amountMinor: 5_800_000, ...extra });

describe('textos de los créditos', () => {
  it('installmentStateText: pagada, sin movimiento, para confirmar, hoy y más adelante', () => {
    expect(installmentStateText(item({ payment: { kind: 'transaction', date: d('2027-03-14'), transactionId: 't' } }), d('2027-03-20'))).toBe(
      'Pagada el 14/03/2027',
    );
    expect(installmentStateText(item({ payment: { kind: 'none', date: d('2027-03-15') } }), d('2027-03-20'))).toBe(
      'Pagada el 15/03/2027 (sin movimiento)',
    );
    expect(installmentStateText(item(), d('2027-03-16'))).toBe('¿Se debitó?');
    expect(installmentStateText(item(), d('2027-03-15'))).toBe('Vence hoy · ¿se debitó?');
    expect(installmentStateText(item(), d('2027-03-01'))).toBe('Vence el 15/03/2027');
  });

  it('creditProgressText: la próxima cuota y lo que queda, o terminado', () => {
    const pending: CreditStatus = { paidCount: 2, pendingCount: 10, remainingMinor: 58_000_000, totalMinor: 69_600_000, next: item(), toConfirm: [] };
    expect(creditProgressText(pending, 'ARS')).toBe(`Cuota 3 de 12 · te quedan ${ars(58_000_000)}`);
    expect(creditProgressText({ ...pending, paidCount: 1, pendingCount: 0, next: null }, 'ARS')).toBe('Terminado · 1 cuota');
  });

  it('financialCostText: con costo, sin costo o con descuento', () => {
    expect(financialCostText({ costMinor: 9_600_000, percent: 16 }, 'ARS')).toBe(`Costo financiero: ${ars(9_600_000)} (16 % sobre el precio de contado)`);
    expect(financialCostText({ costMinor: 0, percent: 0 }, 'ARS')).toBe('Sin costo financiero');
    expect(financialCostText({ costMinor: -100, percent: -1 }, 'ARS')).toBe('Sin costo financiero');
  });

  it('scheduleText: 1 cuota o varias', () => {
    expect(scheduleText([300_000], [d('2027-01-10')], 'ARS')).toBe(`1 cuota de ${ars(300_000)}, vence el 10/01/2027`);
    expect(scheduleText([5_800_000, 5_800_000], [d('2027-01-15'), d('2027-02-15')], 'ARS')).toBe(
      `2 cuotas de ${ars(5_800_000)}, del 15/01/2027 al 15/02/2027`,
    );
    expect(scheduleText([333_334, 333_333, 333_333], [d('2027-01-15'), d('2027-02-15'), d('2027-03-15')], 'ARS')).toBe(
      '3 cuotas, del 15/01/2027 al 15/03/2027',
    );
    expect(scheduleText([], [], 'ARS')).toBe('');
  });

  it('savingText, installmentsRangeText y fullDate', () => {
    expect(savingText(3_600_000, 'ARS')).toBe(`Ahorraste ${ars(3_600_000)}`);
    expect(installmentsRangeText(1, 1, 12)).toBe('Cuota 1 de 12');
    expect(installmentsRangeText(6, 12, 12)).toBe('Cuotas 6 a 12 de 12');
    expect(fullDate(d('2027-01-05'))).toBe('05/01/2027');
  });

  it('creditErrorMessage: los códigos de F11, sin datos', () => {
    expect(creditErrorMessage(new ValidationError('installment-paid'))).toBe('Esa cuota ya está pagada.');
    expect(creditErrorMessage(new ValidationError('credit-has-payments'))).toBe('Primero deshacé los pagos de este crédito.');
    expect(creditErrorMessage(new ValidationError('invalid-credit'))).toBe('Revisá las fechas y la cantidad de cuotas.');
    expect(creditErrorMessage(new ValidationError('not-found'))).toBe('Ese crédito o esa cuota ya no existen.');
    expect(creditErrorMessage(new ValidationError('already-imported'))).toBe('Esa fila del reporte ya está resuelta.');
    expect(creditErrorMessage(new Error('falló con 900000000001'))).not.toContain('9000');
  });
});
