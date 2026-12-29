import { describe, expect, it } from 'vitest';
import {
  FaceIdMismatchError,
  FaceIdSetupInterruptedError,
  ImportBatchError,
  InstallGuardError,
  InvalidVaultError,
  PrfUnavailableError,
  ReadOnlyVaultError,
  UnsupportedDataVersionError,
  WrongPassphraseError,
} from '../app';
import type { DraftError } from '../app';
import {
  BackupFormatError,
  BackupSelfCheckError,
  CorruptBackupError,
  RestoreFailedError,
  UnsupportedBackupFormatError,
} from '../backup';
import { WeakPassphraseError } from '../crypto';
import { ImportFormatError, ValidationError, parseMpReport } from '../domain';
import { mpReportText } from '../domain/mp-report.fixture';
import type { AmountParseReason, ValidationCode } from '../domain';
import { VaultChangedError, VaultExistsError } from '../storage';
import {
  backupErrorMessage,
  cardErrorMessage,
  categoryErrorMessage,
  draftErrorMessage,
  budgetErrorMessage,
  goalErrorMessage,
  recurringErrorMessage,
  exportErrorMessage,
  faceIdSetupErrorMessage,
  faceIdUnlockErrorMessage,
  importBatchErrorMessage,
  importFileErrorMessage,
  passphraseChangeErrorMessage,
  paymentErrorMessage,
  transactionErrorMessage,
  unlockErrorMessage,
  unmarkErrorMessage,
} from './error-messages';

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
  'invalid-payment',
  'statement-paid',
  'already-imported',
  'invalid-recurring',
  'recurring-stale',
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
    expect(cardErrorMessage(new ValidationError('in-use'))).toBe('Tiene compras o pagos: archivala.');
    expect(cardErrorMessage(new ValidationError('invalid-payment'))).toBe(
      'Revisá el pago: montos y cotización mayores a 0.',
    );
    expect(cardErrorMessage(new ValidationError('statement-paid'))).toBe(
      'Ese resumen tiene pagos: borralos antes de cambiar las fechas.',
    );
    expect(cardErrorMessage(new ValidationError('invalid-statement-dates'))).not.toBe(GENERIC);
    expect(cardErrorMessage(new ValidationError('duplicate-name'))).not.toBe(GENERIC);
    expect(cardErrorMessage(new Error('falló con 123456'))).toBe(GENERIC);
  });

  it('los mensajes de pagos: not-found es propio y el resto delega en tarjetas', () => {
    expect(paymentErrorMessage(new ValidationError('not-found'))).toBe('Ese pago ya no existe.');
    expect(paymentErrorMessage(new ValidationError('invalid-payment'))).toBe(
      cardErrorMessage(new ValidationError('invalid-payment')),
    );
    expect(paymentErrorMessage(new ValidationError('unknown-card'))).toBe(
      cardErrorMessage(new ValidationError('unknown-card')),
    );
    expect(paymentErrorMessage(new Error('falló con 123456'))).toBe(GENERIC);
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

describe('mensajes de backup', () => {
  const BACKUP_GENERIC = 'No se pudo abrir el backup. No se cambió nada.';

  it('cada error de backup tiene su mensaje: nunca el genérico ni el message del error', () => {
    const errors: Error[] = [
      new BackupFormatError('too-large'),
      new BackupFormatError('malformed'),
      new UnsupportedBackupFormatError(),
      new UnsupportedDataVersionError(),
      new WrongPassphraseError(),
      new CorruptBackupError(new Error('falló con 123456')),
      new InstallGuardError(),
      new VaultExistsError(),
      new BackupSelfCheckError(),
    ];
    const messages = new Set<string>();
    for (const error of errors) {
      const fixed = backupErrorMessage(error);
      // Si el mensaje saliera de error.message, este dato aparecería.
      error.message = 'secreto 123456';
      const message = backupErrorMessage(error);
      expect(message, error.name).toBe(fixed);
      expect(message, error.name).not.toBe(BACKUP_GENERIC);
      expect(message, error.name).not.toBe('');
      expect(message, error.name).not.toContain('123456');
      messages.add(message);
    }
    // Solo las dos versiones nuevas comparten texto: 9 errores, 8 textos.
    expect(messages.size).toBe(8);
    expect(backupErrorMessage(new BackupFormatError('too-large'))).not.toBe(
      backupErrorMessage(new BackupFormatError('malformed')),
    );
    expect(backupErrorMessage(new WrongPassphraseError())).toBe(
      'Esa frase no abre este backup. Si estás seguro de la frase, el archivo puede estar dañado.',
    );
    expect(backupErrorMessage(new UnsupportedDataVersionError())).toBe(
      backupErrorMessage(new UnsupportedBackupFormatError()),
    );
  });

  it('modo consulta (F8b): ReadOnlyVaultError y la versión más nueva en una pestaña tienen su texto', () => {
    const readOnly = new ReadOnlyVaultError();
    readOnly.message = 'secreto 123456';
    expect(backupErrorMessage(readOnly)).toBe('Estás viendo un backup: no se puede modificar.');
    for (const error of [new UnsupportedDataVersionError(), new UnsupportedBackupFormatError()]) {
      error.message = 'secreto 123456';
      const inTab = backupErrorMessage(error, { inTab: true });
      expect(inTab, error.name).toBe(
        'Este backup es de una versión más nueva de la app. Tocá «Actualizar» en el aviso de versión nueva (si no aparece, recargá la página) y probá de nuevo.',
      );
      expect(backupErrorMessage(error), error.name).toBe(
        'Este backup es de una versión más nueva de la app. Actualizala y probá de nuevo.',
      );
    }
    // En una pestaña, el resto de los mensajes no cambia.
    expect(backupErrorMessage(new WrongPassphraseError(), { inTab: true })).toBe(
      backupErrorMessage(new WrongPassphraseError()),
    );
  });

  it('un error cualquiera da el genérico, sin datos', () => {
    const message = backupErrorMessage(new Error('falló con 123456'));
    expect(message).toBe(BACKUP_GENERIC);
    expect(message).not.toContain('123456');
    expect(backupErrorMessage('texto')).toBe(BACKUP_GENERIC);
  });

  it('exportar: siempre el mismo mensaje fijo', () => {
    expect(exportErrorMessage()).toBe('No se pudo preparar el backup. Probá de nuevo.');
    expect(backupErrorMessage(new BackupSelfCheckError())).toBe(exportErrorMessage());
  });

  it('una restauración fallida llega al desbloqueo con su mensaje', () => {
    const message = unlockErrorMessage(new RestoreFailedError(new Error('falló con 123456')));
    expect(message).toBe('No se pudo restaurar. Tus datos siguen como estaban.');
    expect(message).not.toContain('123456');
  });
});

describe('R2c: cambiar la frase y la bóveda cambiada', () => {
  it('unlockErrorMessage con VaultChangedError', () => {
    expect(unlockErrorMessage(new VaultChangedError())).toBe('La bóveda cambió en otra pestaña. Volvé a desbloquear.');
  });

  it('passphraseChangeErrorMessage', () => {
    expect(passphraseChangeErrorMessage(new WrongPassphraseError())).toBe('La frase actual no es correcta.');
    expect(passphraseChangeErrorMessage(new WeakPassphraseError(12))).toBe(
      'La frase nueva tiene que tener al menos 12 caracteres.',
    );
    expect(passphraseChangeErrorMessage(new VaultChangedError())).toMatch(/otra pestaña/);
    expect(passphraseChangeErrorMessage(new InvalidVaultError())).toMatch(/dañados/);
    const generic = passphraseChangeErrorMessage(new Error('falló con 123456'));
    expect(generic).toBe('No se pudo cambiar la frase. Sigue siendo la de antes.');
  });
});

describe('R2d: Face ID', () => {
  it('faceIdUnlockErrorMessage', () => {
    expect(faceIdUnlockErrorMessage(new DOMException('x', 'NotAllowedError'))).toMatch(/^Cancelaste Face ID/);
    expect(faceIdUnlockErrorMessage(new PrfUnavailableError())).toBe('Face ID no devolvió la clave. Entrá con la frase.');
    expect(faceIdUnlockErrorMessage(new FaceIdMismatchError())).toMatch(/volvé a activarlo/);
    expect(faceIdUnlockErrorMessage(new Error('falló con 123456'))).toBe(
      'No se pudo entrar con Face ID. Entrá con la frase.',
    );
  });

  it('faceIdSetupErrorMessage', () => {
    expect(faceIdSetupErrorMessage(new DOMException('x', 'NotAllowedError'))).toMatch(/^Cancelaste Face ID/);
    expect(faceIdSetupErrorMessage(new PrfUnavailableError())).toMatch(/PRF/);
    expect(faceIdSetupErrorMessage(new WrongPassphraseError())).toBe('La frase no es correcta.');
    expect(faceIdSetupErrorMessage(new FaceIdSetupInterruptedError())).toMatch(/Empezá de nuevo/);
    expect(faceIdSetupErrorMessage(new Error('falló con 123456'))).toBe(
      'No se pudo cambiar Face ID. Todo sigue como antes.',
    );
  });
});

describe('F9: importar de Mercado Pago', () => {
  const row = parseMpReport(
    mpReportText([{ id: '900000000060', amount: '-1234.00', at: '2026-12-06T23:30:00.000-04:00' }]),
  ).rows[0];

  it('cada motivo de formato tiene su mensaje, con la línea y sin el contenido', () => {
    const seen = new Set<string>();
    for (const reason of ['too-large', 'not-mp-report', 'bad-line', 'duplicate-row', 'unsupported-currency'] as const) {
      const message = importFileErrorMessage(
        new ImportFormatError(reason, reason === 'bad-line' || reason === 'unsupported-currency' ? 12 : null),
      );
      expect(message).not.toBe('No se pudo leer el archivo. Probá de nuevo.');
      seen.add(message);
    }
    expect(seen.size).toBe(5);
    expect(importFileErrorMessage(new ImportFormatError('bad-line', 12))).toContain('línea 12');
    expect(importFileErrorMessage(new Error('falló con 900000000060'))).toBe('No se pudo leer el archivo. Probá de nuevo.');
  });

  it('un error del lote dice qué fila (día y hora) y que no se guardó nada', () => {
    if (row === undefined) throw new Error('falta la fila');
    const message = importBatchErrorMessage(new ImportBatchError(new ValidationError('archived-category'), row));
    expect(message).toBe('La fila de las 00:30 del lun 7 dic: Esa categoría está archivada. No se guardó nada.');
    expect(importBatchErrorMessage(new ValidationError('already-imported'))).toContain('ya se importó');
    expect(importBatchErrorMessage(new Error('1234'))).not.toContain('1234');
  });

  it('volver a pendientes: in-use explica cómo deshacer una fila importada', () => {
    expect(unmarkErrorMessage(new ValidationError('in-use'))).toContain('borralo desde Movimientos');
    expect(unmarkErrorMessage(new ValidationError('not-found'))).toBe('Esa fila ya no estaba marcada.');
    expect(unmarkErrorMessage(new Error('x'))).toBe('No se pudo cambiar. Probá de nuevo.');
  });
});

describe('F5: recurrentes', () => {
  it('cada error de una regla tiene su mensaje, sin datos', () => {
    expect(recurringErrorMessage(new ValidationError('recurring-stale'))).toContain('ya se resolvió');
    expect(recurringErrorMessage(new ValidationError('invalid-recurring'))).toContain('12 meses');
    expect(recurringErrorMessage(new ValidationError('archived-account'))).toBe('Esa cuenta está archivada.');
    expect(recurringErrorMessage(new ValidationError('not-found'))).toBe('Esa regla ya no existe.');
    expect(recurringErrorMessage(new Error('Alquiler 350000'))).toBe('No se pudo guardar. Probá de nuevo.');
  });
});

describe('Ajustes: categorías', () => {
  it('cada error de una categoría tiene su mensaje, sin datos', () => {
    expect(categoryErrorMessage(new ValidationError('duplicate-name'))).toBe('Ya tenés una categoría con ese nombre.');
    expect(categoryErrorMessage(new ValidationError('not-found'))).toBe('Esa categoría ya no existe.');
    expect(categoryErrorMessage(new ValidationError('name-required'))).toBe('El nombre es obligatorio.');
    expect(categoryErrorMessage(new Error('Fútbol'))).toBe('No se pudo guardar. Probá de nuevo.');
  });
});

describe('F6: objetivos', () => {
  it('cada error de un objetivo tiene su mensaje, sin datos', () => {
    expect(goalErrorMessage(new ValidationError('goal-overdrawn'))).toContain('No alcanza');
    expect(goalErrorMessage(new ValidationError('invalid-goal'))).toContain('este mes o uno posterior');
    expect(goalErrorMessage(new ValidationError('goal-full'))).toContain('1.000 movimientos');
    expect(goalErrorMessage(new ValidationError('archived-goal'))).toContain('reactivalo');
    expect(goalErrorMessage(new ValidationError('not-found'))).toBe('Ese objetivo o movimiento ya no existe.');
    expect(goalErrorMessage(new Error('Viaje 700000'))).toBe('No se pudo guardar. Probá de nuevo.');
  });
});

describe('F10: presupuestos', () => {
  it('cada error de un presupuesto tiene su mensaje, sin datos', () => {
    expect(budgetErrorMessage(new ValidationError('invalid-budget'))).toBe('Elegí una categoría de gasto.');
    expect(budgetErrorMessage(new ValidationError('duplicate-budget'))).toBe('Esa categoría ya tiene tope en esa moneda.');
    expect(budgetErrorMessage(new ValidationError('budget-full'))).toContain('más cambios de monto');
    expect(budgetErrorMessage(new ValidationError('archived-category'))).toBe('Esa categoría está archivada.');
    expect(budgetErrorMessage(new ValidationError('not-found'))).toBe('Ese presupuesto ya no existe.');
    expect(budgetErrorMessage(new Error('Supermercado 400000'))).toBe('No se pudo guardar. Probá de nuevo.');
  });
});
