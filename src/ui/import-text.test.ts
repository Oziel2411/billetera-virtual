import { describe, expect, it } from 'vitest';
import { parseMpReport } from '../domain';
import type { MpRow } from '../domain';
import { mpReportText } from '../domain/mp-report.fixture';
import { decisionLabel, plural, rowHint } from './import-text';

function row(options: { method?: string; type?: string; amount?: string; subUnit?: string }): MpRow {
  const parsed = parseMpReport(
    mpReportText([{ id: '900000000070', at: '2026-12-10T10:00:00.000-04:00', amount: '-1.00', ...options }]),
  ).rows[0];
  if (parsed === undefined) throw new Error('sin fila');
  return parsed;
}

describe('rowHint', () => {
  it('traduce los valores conocidos y muestra siempre el valor crudo', () => {
    expect(rowHint(row({ subUnit: 'QR' }))).toBe('Pago con QR (available_money · QR)');
    expect(rowHint(row({ subUnit: 'Checkouts' }))).toBe('Compra online (available_money · Checkouts)');
    expect(rowHint(row({ method: 'bank_transfer', amount: '1.00' }))).toBe(
      'Transferencia desde un banco (bank_transfer)',
    );
    expect(rowHint(row({ type: 'REFUND', amount: '1.00' }))).toBe('Reintegro (REFUND · available_money)');
  });

  it('un valor desconocido se ve tal cual, con una pista genérica', () => {
    expect(rowHint(row({ type: 'CHARGEBACK', method: '' }))).toBe('Salida de dinero (CHARGEBACK)');
    expect(rowHint(row({ method: '', amount: '1.00' }))).toBe('Entrada de dinero');
  });
});

describe('textos', () => {
  it('decisiones y plurales', () => {
    expect(decisionLabel('matched')).toBe('Ya estaba cargada');
    expect(plural(1, 'fila', 'filas')).toBe('1 fila');
    expect(plural(3, 'fila', 'filas')).toBe('3 filas');
  });
});
