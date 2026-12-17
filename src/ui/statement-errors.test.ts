import { describe, expect, it } from 'vitest';
import { CardStatementBatchError } from '../app';
import { StatementFormatError, ValidationError, parseGaliciaVisa } from '../domain';
import type { StatementFormatReason } from '../domain';
import { statementItems } from '../domain/galicia-visa.fixture';
import { cardStatementBatchErrorMessage, statementFileErrorMessage } from './error-messages';

const REASONS: StatementFormatReason[] = [
  'too-large',
  'not-pdf',
  'pdf-password',
  'no-text',
  'not-galicia-visa',
  'layout-changed',
  'unknown-line',
  'bad-line',
  'totals-mismatch',
  'total-mismatch',
  'missing-dates',
  'usd-mismatch',
];

describe('mensajes del resumen en PDF', () => {
  it('cada código tiene su propio mensaje', () => {
    const messages = REASONS.map((reason) => statementFileErrorMessage(new StatementFormatError(reason)));
    expect(new Set(messages).size).toBe(REASONS.length);
  });

  it('lleva la página y la fila, y con una suma que no da, cuánto suma y cuánto dice', () => {
    const message = statementFileErrorMessage(
      new StatementFormatError('totals-mismatch', { page: 2, row: 14 }, { currency: 'ARS', sumMinor: 1_00, statedMinor: 2_00 }),
    );
    expect(message).toContain('fila 14 de la página 2');
    expect(message).toContain('1,00');
    expect(message).toContain('2,00');
  });

  it('un error desconocido no muestra su texto', () => {
    expect(statementFileErrorMessage(new Error('DATO SECRETO'))).not.toContain('SECRETO');
  });

  it('el error de un lote dice qué consumo', () => {
    const statement = parseGaliciaVisa(statementItems({ consumos: [{ date: '03-11-26', reference: 'SUPERMERCADO EJEMPLO', voucher: '1', ars: 1_00 }] }));
    const line = statement.lines[0];
    if (line === undefined) throw new Error('sin línea');
    const message = cardStatementBatchErrorMessage(new CardStatementBatchError(new ValidationError('already-imported'), line));
    expect(message).toContain('SUPERMERCADO EJEMPLO');
    expect(message).toContain('No se guardó nada');
  });
});
