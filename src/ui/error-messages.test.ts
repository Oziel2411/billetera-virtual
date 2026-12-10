import { describe, expect, it } from 'vitest';
import type { DraftError } from '../app';
import { ValidationError } from '../domain';
import type { AmountParseReason, ValidationCode } from '../domain';
import { cardErrorMessage, draftErrorMessage, transactionErrorMessage } from './error-messages';

const GENERIC = 'No se pudo guardar. Probá de nuevo.';

const REASONS: readonly (AmountParseReason | 'zero')[] = [
  'empty',
  'invalid-chars',
  'malformed',
  'ambiguous',
  'bad-grouping',
  'too-many-decimals',
  'too-large',
  'zero',
];

const CODES: readonly ValidationCode[] = [
  'name-required',
  'name-too-long',
  'duplicate-name',
  'currency-mismatch',
  'archived-account',
  'archived-category',
  'unknown-account',
  'unknown-category',
  'unknown-card',
  'archived-card',
  'invalid-day',
  'invalid-statement-dates',
  'invalid-amount',
  'invalid-installments',
  'invalid-date',
  'invalid-icon',
  'note-too-long',
  'in-use',
  'not-found',
];

describe('mensajes de error', () => {
  it('cada DraftError tiene un mensaje propio', () => {
    const errors: DraftError[] = [
      ...REASONS.map((reason): DraftError => ({ field: 'amount', reason })),
      { field: 'installments' },
      { field: 'category' },
      { field: 'source' },
    ];
    for (const error of errors) {
      const message = draftErrorMessage(error);
      expect(message).not.toBe('');
      expect(message).not.toBe(GENERIC);
    }
  });

  it('cada ValidationCode tiene un mensaje propio, distinto del genérico', () => {
    for (const code of CODES) {
      const message = transactionErrorMessage(new ValidationError(code));
      expect(message).not.toBe('');
      expect(message).not.toBe(GENERIC);
    }
  });

  it('los mensajes de tarjetas son propios y no filtran datos', () => {
    expect(cardErrorMessage(new ValidationError('in-use'))).toBe('Tiene compras: archivala.');
    expect(cardErrorMessage(new ValidationError('invalid-statement-dates'))).not.toBe(GENERIC);
    expect(cardErrorMessage(new ValidationError('duplicate-name'))).not.toBe(GENERIC);
    expect(cardErrorMessage(new Error('falló con 123456'))).toBe(GENERIC);
  });

  it('un Error cualquiera devuelve el genérico', () => {
    expect(transactionErrorMessage(new Error('boom'))).toBe(GENERIC);
    expect(transactionErrorMessage('texto')).toBe(GENERIC);
  });

  it('el genérico de borrar es propio', () => {
    expect(transactionErrorMessage(new Error('boom'), 'delete')).toBe('No se pudo borrar. Probá de nuevo.');
    expect(transactionErrorMessage(new ValidationError('in-use'), 'delete')).toBe('No se pudo borrar el movimiento.');
  });

  it('no filtra datos del message', () => {
    const message = transactionErrorMessage(new Error('falló con 123456'));
    expect(message).toBe(GENERIC);
    expect(message).not.toContain('123456');
  });
});
