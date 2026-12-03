import {
  CRYPTO_VERSION,
  KDF_HASH,
  KDF_ITERATIONS,
  MIN_KDF_ITERATIONS,
  MIN_PASSPHRASE_CODEPOINTS,
  SALT_BYTES,
  WeakPassphraseError,
  checkVerifier,
  createVerifier,
  deriveKey,
  generateSalt,
  passphraseLength,
} from '../crypto';
import { VaultExistsError } from '../storage';
import type { StorageAdapter, VaultMeta } from '../storage';
import { InstallGuardError, InvalidVaultError, NoVaultError, WrongPassphraseError } from './errors';
import { canCreateVault } from './install-guard';
import type { InstallContext } from './install-guard';

/**
 * Crea la bóveda. La guardia de instalación se aplica acá, no solo en la UI.
 * Nunca pisa una bóveda existente ni se crea sobre registros huérfanos.
 */
export async function createVault(
  adapter: StorageAdapter,
  passphrase: string,
  ctx: InstallContext,
): Promise<CryptoKey> {
  if (!canCreateVault(ctx)) {
    throw new InstallGuardError();
  }
  if (passphraseLength(passphrase) < MIN_PASSPHRASE_CODEPOINTS) {
    throw new WeakPassphraseError(MIN_PASSPHRASE_CODEPOINTS);
  }
  if ((await adapter.getMeta()) !== undefined) {
    throw new VaultExistsError();
  }
  if ((await adapter.countRecords()) > 0) {
    throw new VaultExistsError('Hay datos sin bóveda en este dispositivo. No se crea una nueva.');
  }
  const salt = generateSalt();
  const key = await deriveKey(passphrase, salt, KDF_ITERATIONS);
  const verifier = await createVerifier(key);
  await adapter.initMeta({
    id: 'vault',
    salt,
    kdf: { name: 'PBKDF2', hash: KDF_HASH, iterations: KDF_ITERATIONS },
    cryptoVersion: CRYPTO_VERSION,
    verifier,
  });
  return key;
}

/** La meta viene del disco: puede estar adulterada aunque el tipo diga otra cosa. */
function assertMetaValid(meta: VaultMeta): void {
  const version: number = meta.cryptoVersion;
  const name: string = meta.kdf.name;
  const hash: string = meta.kdf.hash;
  const iterations: number = meta.kdf.iterations;
  if (
    version !== CRYPTO_VERSION ||
    name !== 'PBKDF2' ||
    hash !== KDF_HASH ||
    !Number.isInteger(iterations) ||
    iterations < MIN_KDF_ITERATIONS ||
    meta.salt.length < SALT_BYTES
  ) {
    throw new InvalidVaultError();
  }
}

export async function unlockVault(adapter: StorageAdapter, passphrase: string): Promise<CryptoKey> {
  const meta = await adapter.getMeta();
  if (meta === undefined) {
    throw new NoVaultError();
  }
  assertMetaValid(meta);
  const key = await deriveKey(passphrase, meta.salt, meta.kdf.iterations);
  if (!(await checkVerifier(key, meta.verifier))) {
    throw new WrongPassphraseError();
  }
  return key;
}
