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
