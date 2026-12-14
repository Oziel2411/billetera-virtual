// R2c/R2d: la clave de datos (DEK) y sus copias envueltas (docs/PLAN-R2cd.md §1, T1, T3 y T10).
import { IV_BYTES } from './constants';
import { utf8Encode } from './encoding';
import { DecryptionError } from './errors';
import type { Bytes, EncryptedPayload } from './types';

/** Cada copia envuelta lleva su propósito en el AAD: una no se puede pasar por la otra. */
export type DekCopy = 'frase' | 'faceid';

const dekAad = (copy: DekCopy): Bytes => utf8Encode(`billetera/v2/meta/dek-${copy}`);
const FACE_ID_INFO = 'billetera/v2/faceid-kek';

/**
 * DEK nueva, **extraíble** porque hay que envolverla. Usala solo dentro de la función que la
 * envuelve: la sesión trabaja con la copia no extraíble que devuelve `unwrapDek(…, false)`.
 */
export function generateDek(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

/** Envuelve la DEK con una KEK (`wrapKey`), con AES-GCM, IV propio y el AAD de la copia. */
export async function wrapDek(dek: CryptoKey, kek: CryptoKey, copy: DekCopy): Promise<EncryptedPayload> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const wrapped = await crypto.subtle.wrapKey('raw', dek, kek, {
    name: 'AES-GCM',
    iv,
    additionalData: dekAad(copy),
  });
  return { iv, ciphertext: new Uint8Array(wrapped) };
}

/**
 * Desenvuelve la DEK. `DecryptionError('auth')` si la KEK, el AAD o los bytes no coinciden:
 * no se puede distinguir una frase incorrecta de una copia dañada.
 */
export async function unwrapDek(
  wrapped: EncryptedPayload,
  kek: CryptoKey,
  copy: DekCopy,
  extractable: boolean,
): Promise<CryptoKey> {
  try {
    return await crypto.subtle.unwrapKey(
      'raw',
      wrapped.ciphertext,
      kek,
      { name: 'AES-GCM', iv: wrapped.iv, additionalData: dekAad(copy) },
      { name: 'AES-GCM', length: 256 },
      extractable,
      ['encrypt', 'decrypt'],
    );
  } catch (cause) {
    throw new DecryptionError('auth', cause);
  }
}

/**
 * KEK de Face ID: HKDF-SHA256 sobre la salida PRF de WebAuthn. No extraíble; solo envuelve y
 * desenvuelve. La salida PRF nunca se usa directo como clave.
 */
export async function deriveFaceIdKek(prfOutput: Bytes): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8Encode(FACE_ID_INFO) },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}
