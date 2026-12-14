import { CRYPTO_VERSION } from './constants';
import type { CryptoVersion } from './constants';
import type { Bytes } from './types';

/**
 * Normaliza la frase a NFC. Es parte del formato de la bóveda (`cryptoVersion` 1 y 2):
 * iOS y Windows pueden codificar `á`/`ñ` distinto y el backup se importa en otro equipo.
 * No se hace `trim`.
 */
export function normalizePassphrase(passphrase: string): string {
  return passphrase.normalize('NFC');
}

/** Largo en code points (no en unidades UTF-16), después de NFC. */
export function passphraseLength(passphrase: string): number {
  return Array.from(normalizePassphrase(passphrase)).length;
}

export function utf8Encode(text: string): Bytes {
  return new TextEncoder().encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/**
 * Datos autenticados adicionales: atan cada blob a su `store` + `id` y a la versión del cifrado.
 * La v1 solo se usa para leer una bóveda o un backup viejos (migración e importación).
 */
export function aadFor(store: string, id: string, version: CryptoVersion = CRYPTO_VERSION): Bytes {
  return utf8Encode(`billetera/v${String(version)}/${store}/${id}`);
}
