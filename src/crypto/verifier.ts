import { decrypt, encrypt } from './aead';
import { CRYPTO_VERSION } from './constants';
import { aadFor } from './encoding';
import { DecryptionError } from './errors';
import type { EncryptedPayload } from './types';

const VERIFIER_CONTENT = { kind: 'billetera-verifier', v: CRYPTO_VERSION } as const;
const verifierAad = () => aadFor('meta', 'verifier');

export function createVerifier(key: CryptoKey): Promise<EncryptedPayload> {
  return encrypt(key, VERIFIER_CONTENT, verifierAad());
}

/**
 * `false` solo si la clave es incorrecta (falla de autenticación). Si descifra pero el
 * contenido no coincide, lanza: es corrupción, no una frase equivocada.
 */
export async function checkVerifier(key: CryptoKey, payload: EncryptedPayload): Promise<boolean> {
  let value: unknown;
  try {
    value = await decrypt(key, payload, verifierAad());
  } catch (error) {
    if (error instanceof DecryptionError && error.reason === 'auth') {
      return false;
    }
    throw error;
  }
  if (JSON.stringify(value) !== JSON.stringify(VERIFIER_CONTENT)) {
    throw new DecryptionError('parse');
  }
  return true;
}
