export const KDF_ITERATIONS = 600_000;
export const MIN_KDF_ITERATIONS = 600_000;
export const KDF_HASH = 'SHA-256';
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
/** 1: datos cifrados con la clave de la frase. 2: con una DEK envuelta (R2c, docs/PLAN-R2cd.md). */
export const CRYPTO_VERSION = 2;
export type CryptoVersion = 1 | 2;
export const MIN_PASSPHRASE_CODEPOINTS = 12;
/** DEK de AES-256 envuelta con AES-GCM: 32 bytes de clave + 16 de tag. */
export const WRAPPED_DEK_BYTES = 48;
/** Sal de la extensión PRF de WebAuthn (R2d). */
export const PRF_SALT_BYTES = 32;
