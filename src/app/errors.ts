import type { MpRow, StatementCharge, StatementLine, ValidationError } from '../domain';

export class InstallGuardError extends Error {
  override readonly name = 'InstallGuardError';

  constructor() {
    super('La bóveda solo se puede crear desde la app instalada.');
  }
}

export class NoVaultError extends Error {
  override readonly name = 'NoVaultError';

  constructor() {
    super('No hay una bóveda en este dispositivo.');
  }
}

export class WrongPassphraseError extends Error {
  override readonly name = 'WrongPassphraseError';

  constructor() {
    super('Frase incorrecta.');
  }
}

/** La meta guardada no cumple el formato esperado (adulterada o corrupta). */
export class InvalidVaultError extends Error {
  override readonly name = 'InvalidVaultError';

  constructor() {
    super('La configuración de la bóveda no es válida.');
  }
}

/** Un registro no descifra o no valida. Lleva el nombre de la colección, nunca datos. */
export class CorruptDataError extends Error {
  override readonly name = 'CorruptDataError';
  readonly collection: string;

  constructor(collection: string) {
    super(`Los datos de "${collection}" están dañados.`);
    this.collection = collection;
  }
}

/** La copia de Face ID no abrió la bóveda: otra passkey, otra salida PRF o una copia dañada (R2d). */
export class FaceIdMismatchError extends Error {
  override readonly name = 'FaceIdMismatchError';

  constructor() {
    super('Face ID no abrió la bóveda.');
  }
}

/** La activación de Face ID se cortó (bloqueo, cancelar o un paso fuera de orden). No se escribió nada. */
export class FaceIdSetupInterruptedError extends Error {
  override readonly name = 'FaceIdSetupInterruptedError';

  constructor() {
    super('Se interrumpió la activación de Face ID.');
  }
}

/** Los datos guardados son de una versión más nueva que la que soporta la app. */
export class UnsupportedDataVersionError extends Error {
  override readonly name = 'UnsupportedDataVersionError';

  constructor() {
    super('Los datos son de una versión más nueva de la app.');
  }
}

/** Escritura en un backup abierto en modo consulta (docs/PLAN-F8b.md): no llega al adapter. */
export class ReadOnlyVaultError extends Error {
  override readonly name = 'ReadOnlyVaultError';

  constructor() {
    super('El backup está abierto en solo lectura.');
  }
}

/**
 * Una decisión del lote de importación no pasó la validación (docs/PLAN-F9.md §4). No se guardó nada
 * del lote. Lleva la fila, para que la pantalla diga cuál ("la de las 23:30 del sáb 6 dic").
 */
export class ImportBatchError extends Error {
  override readonly name = 'ImportBatchError';
  readonly validation: ValidationError;
  readonly row: MpRow;

  constructor(validation: ValidationError, row: MpRow) {
    super('Una fila del lote no es válida.', { cause: validation });
    this.validation = validation;
    this.row = row;
  }
}

/**
 * Una decisión del lote de un resumen de tarjeta no pasó la validación (docs/PLAN-R4.md §5). No se
 * guardó nada. Lleva la línea o el cargo, para que la pantalla diga cuál.
 */
export class CardStatementBatchError extends Error {
  override readonly name = 'CardStatementBatchError';
  readonly validation: ValidationError;
  readonly item: StatementLine | StatementCharge;

  constructor(validation: ValidationError, item: StatementLine | StatementCharge) {
    super('Una línea del resumen no es válida.', { cause: validation });
    this.validation = validation;
    this.item = item;
  }
}

/** Otra ventana desbloqueó la billetera: esta dejó de escribir y se bloqueó (revisión de F11b). */
export class VaultOpenedElsewhereError extends Error {
  override readonly name = 'VaultOpenedElsewhereError';

  constructor() {
    super('La billetera se abrió en otra ventana.');
  }
}
