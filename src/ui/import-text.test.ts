import { describe, expect, it } from 'vitest';
import { parseMpReport } from '../domain';
import type { MpRow } from '../domain';
import { mpReportText, mpReportTextV2 } from '../domain/mp-report.fixture';
import { CONSUMER_CREDIT_HINT, decisionLabel, plural, rowHint } from './import-text';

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

describe('rowHint de una compra con Mercado Crédito (D9 de docs/PLAN-F11.md)', () => {
  it('dice que no es un ingreso y muestra los valores crudos', () => {
    const [credit] = parseMpReport(
      mpReportTextV2([
        { id: '920000000010', method: 'digital_currency', detail: 'consumer_credits', amount: '3000.00', at: '2026-12-10T10:00:00.000-04:00' },
      ]),
    ).rows;
    if (credit === undefined) throw new Error('sin fila');
    expect(rowHint(credit)).toBe(`${CONSUMER_CREDIT_HINT} (digital_currency · consumer_credits)`);
  });

  it('en el formato nuevo, un valor repetido en PAYMENT_METHOD se muestra una vez', () => {
    const [transfer] = parseMpReport(
      mpReportTextV2([
        { id: '920000000011', method: 'bank_transfer', detail: 'bank_transfer', amount: '20000.00', at: '2026-12-10T10:00:00.000-04:00' },
      ]),
    ).rows;
    if (transfer === undefined) throw new Error('sin fila');
    expect(rowHint(transfer)).toBe('Transferencia desde un banco (bank_transfer)');
  });

  it('una entrada digital_currency sin consumer_credits sigue siendo una entrada de dinero', () => {
    expect(rowHint(row({ method: 'digital_currency', amount: '1.00' }))).toBe('Entrada de dinero (digital_currency)');
  });
});
