import { IV_BYTES } from './constants';
import { DecryptionError } from './errors';
import { utf8Decode, utf8Encode } from './encoding';
import type { Bytes, EncryptedPayload } from './types';

/**
 * Cifra `data` con AES-GCM. El IV (12 bytes) es nuevo en cada llamada.
 *
 * `data` tiene que ser JSON puro: fechas como string y dinero como enteros.
 * `Date`, `Map`, `Set` y `undefined` no sobreviven al roundtrip.
 * Si `data` no es serializable (da `undefined`), lanza `TypeError`.
 */
export async function encrypt(
  key: CryptoKey,
  data: unknown,
  aad: Bytes,
): Promise<EncryptedPayload> {
  // JSON.stringify devuelve undefined para undefined/función/símbolo, pero su tipo dice `string`.
  const json = JSON.stringify(data) as string | undefined;
  if (json === undefined) {
    throw new TypeError('El valor no se puede serializar a JSON.');
  }
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    utf8Encode(json),
  );
  return { iv, ciphertext: new Uint8Array(encrypted) };
}

/**
 * Descifra y parsea. `DecryptionError('auth')` si la clave, el AAD o los bytes no
 * coinciden; `DecryptionError('parse')` si descifra pero no es JSON válido.
 */
export async function decrypt(
  key: CryptoKey,
  payload: EncryptedPayload,
  aad: Bytes,
): Promise<unknown> {
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: payload.iv, additionalData: aad },
      key,
      payload.ciphertext,
    );
  } catch (cause) {
    throw new DecryptionError('auth', cause);
  }
  try {
    const value: unknown = JSON.parse(utf8Decode(new Uint8Array(plain)));
    return value;
  } catch (cause) {
    throw new DecryptionError('parse', cause);
  }
}
