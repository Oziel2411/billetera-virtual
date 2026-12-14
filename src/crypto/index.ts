export { decrypt, encrypt } from './aead';
export {
  CRYPTO_VERSION,
  IV_BYTES,
  KDF_HASH,
  KDF_ITERATIONS,
  MIN_KDF_ITERATIONS,
  MIN_PASSPHRASE_CODEPOINTS,
  PRF_SALT_BYTES,
  SALT_BYTES,
  WRAPPED_DEK_BYTES,
} from './constants';
export type { CryptoVersion } from './constants';
export { deriveFaceIdKek, generateDek, unwrapDek, wrapDek } from './dek';
export type { DekCopy } from './dek';
export {
  aadFor,
  normalizePassphrase,
  passphraseLength,
  utf8Decode,
  utf8Encode,
} from './encoding';
export { DecryptionError, WeakPassphraseError } from './errors';
export { deriveKey, generateSalt } from './keys';
export type { Bytes, EncryptedPayload } from './types';
export { checkVerifier, createVerifier } from './verifier';
