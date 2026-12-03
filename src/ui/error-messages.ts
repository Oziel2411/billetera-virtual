import {
  CorruptDataError,
  InstallGuardError,
  InvalidVaultError,
  UnsupportedDataVersionError,
  WrongPassphraseError,
} from '../app';
import { DecryptionError, MIN_PASSPHRASE_CODEPOINTS, WeakPassphraseError } from '../crypto';
import {
  AmountParseError,
  CurrencyMismatchError,
  InvalidDateError,
  InvalidEntityError,
  ValidationError,
} from '../domain';
import type { ValidationCode } from '../domain';
import { IntegrityError, VaultExistsError } from '../storage';

// Mensajes fijos: nunca se muestra el texto de una excepción desconocida.

const CORRUPT_MESSAGE =
  'Los datos guardados parecen dañados. No se borró nada: restaurá un backup o pedí ayuda antes de seguir.';

const VALIDATION_MESSAGES: Record<ValidationCode, string> = {
  'name-required': 'El nombre es obligatorio.',
  'name-too-long': 'El nombre es demasiado largo.',
  'duplicate-name': 'Ya existe uno con ese nombre.',
  'currency-mismatch': 'La moneda del movimiento tiene que ser la de la cuenta.',
  'archived-account': 'Esa cuenta está archivada.',
  'archived-category': 'Esa categoría está archivada.',
  'unknown-account': 'La cuenta no existe.',
  'unknown-category': 'La categoría no existe.',
  'invalid-amount': 'El monto no es válido.',
  'invalid-date': 'La fecha no es válida.',
  'invalid-icon': 'El ícono no es válido.',
  'note-too-long': 'La nota es demasiado larga.',
  'in-use': 'Está en uso: archivalo en lugar de borrarlo.',
  'not-found': 'No se encontró el elemento.',
};

/** Errores de datos y de dominio/parsers: ninguno cae en el mensaje genérico. */
function dataErrorMessage(error: unknown): string | null {
  if (
    error instanceof CorruptDataError ||
    error instanceof DecryptionError ||
    error instanceof IntegrityError ||
    error instanceof InvalidVaultError ||
    error instanceof InvalidEntityError
  ) {
    return CORRUPT_MESSAGE;
  }
  if (error instanceof UnsupportedDataVersionError) {
    return 'Estos datos son de una versión más nueva de la app. Actualizala antes de abrirlos.';
  }
  if (error instanceof ValidationError) return VALIDATION_MESSAGES[error.code];
  if (error instanceof CurrencyMismatchError) return VALIDATION_MESSAGES['currency-mismatch'];
  if (error instanceof AmountParseError) return VALIDATION_MESSAGES['invalid-amount'];
  if (error instanceof InvalidDateError) return VALIDATION_MESSAGES['invalid-date'];
  return null;
}

export function setupErrorMessage(error: unknown): string {
  if (error instanceof WeakPassphraseError) {
    return `La frase tiene que tener al menos ${String(MIN_PASSPHRASE_CODEPOINTS)} caracteres.`;
  }
  if (error instanceof InstallGuardError) {
    return 'Para crear la bóveda, instalá la app en el inicio de tu iPhone y abrila desde el ícono.';
  }
  if (error instanceof VaultExistsError) {
    return 'Ya hay una bóveda o datos guardados en este dispositivo. No se creó una nueva.';
  }
  return dataErrorMessage(error) ?? 'No se pudo crear la bóveda. Probá de nuevo.';
}

export function unlockErrorMessage(error: unknown): string {
  if (error instanceof WrongPassphraseError) {
    return 'Frase incorrecta.';
  }
  return dataErrorMessage(error) ?? 'No se pudo desbloquear. Probá de nuevo.';
}
