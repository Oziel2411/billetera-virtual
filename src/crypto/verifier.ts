import { decrypt, encrypt } from './aead';
import { CRYPTO_VERSION } from './constants';
import type { CryptoVersion } from './constants';
import { aadFor } from './encoding';
import { DecryptionError } from './errors';
import type { EncryptedPayload } from './types';

const verifierContent = (version: CryptoVersion) => ({ kind: 'billetera-verifier', v: version }) as const;
const verifierAad = (version: CryptoVersion) => aadFor('meta', 'verifier', version);

/** v1: con la clave de la frase. v2: con la DEK. */
export function createVerifier(
  key: CryptoKey,
  version: CryptoVersion = CRYPTO_VERSION,
): Promise<EncryptedPayload> {
  return encrypt(key, verifierContent(version), verifierAad(version));
}

/**
 * `false` solo si la clave es incorrecta (falla de autenticación). Si descifra pero el
 * contenido no coincide, lanza: es corrupción, no una frase equivocada.
 */
export async function checkVerifier(
  key: CryptoKey,
  payload: EncryptedPayload,
  version: CryptoVersion = CRYPTO_VERSION,
): Promise<boolean> {
  let value: unknown;
  try {
    value = await decrypt(key, payload, verifierAad(version));
  } catch (error) {
    if (error instanceof DecryptionError && error.reason === 'auth') {
      return false;
    }
    throw error;
  }
  if (JSON.stringify(value) !== JSON.stringify(verifierContent(version))) {
    throw new DecryptionError('parse');
  }
  return true;
}
