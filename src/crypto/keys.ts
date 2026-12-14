import { KDF_HASH, MIN_KDF_ITERATIONS, SALT_BYTES } from './constants';
import { normalizePassphrase, utf8Encode } from './encoding';
import type { Bytes } from './types';

export function generateSalt(): Bytes {
  return crypto.getRandomValues(new Uint8Array(SALT_BYTES));
}

/**
 * PBKDF2-SHA256 → AES-GCM-256 no extraíble. La frase se normaliza a NFC.
 * v1: la clave de los datos (`encrypt`/`decrypt`). v2: la KEK que envuelve la DEK
 * (`wrapKey`/`unwrapKey`); en la migración, una sola derivación lleva los dos usos.
 */
export async function deriveKey(
  passphrase: string,
  salt: Bytes,
  iterations: number,
  usages: readonly KeyUsage[] = ['encrypt', 'decrypt'],
): Promise<CryptoKey> {
  if (salt.length < SALT_BYTES) {
    throw new RangeError('El salt es demasiado corto.');
  }
  if (!Number.isInteger(iterations) || iterations < MIN_KDF_ITERATIONS) {
    throw new RangeError('La cantidad de iteraciones del KDF es insuficiente.');
  }
  const material = await crypto.subtle.importKey(
    'raw',
    utf8Encode(normalizePassphrase(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: KDF_HASH, salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    [...usages],
  );
}
