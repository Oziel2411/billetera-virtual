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
import type { EncryptedRecord, StorageAdapter, VaultMeta } from '../storage';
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

/**
 * La meta viene del disco o de un backup: puede estar adulterada aunque el tipo diga otra cosa.
 * Nunca se restaura una meta que `unlockVault` rechazaría.
 */
export function assertMetaValid(meta: VaultMeta): void {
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

/** Lo que se escribe al restaurar: la meta del backup y los registros que pasaron la validación. */
export interface RestorableVault {
  readonly meta: VaultMeta;
  readonly records: readonly EncryptedRecord[];
}

/**
 * Restaura un backup ya validado (`stageBackup`). Escribe exactamente esos bytes, sin volver a
 * cifrar: lo validado es lo escrito.
 * 1. Guardia de instalación, como `createVault`: restaurar crea una bóveda.
 * 2. Si hay meta o registros (aunque sean huérfanos) y `replaceExisting` no es `true`,
 *    `VaultExistsError` sin escribir nada. Solo el checkbox de la confirmación lo pone en `true`.
 * 3. `replaceVault`: atómica. Si falla, el dispositivo queda como estaba.
 */
export async function restoreVault(
  adapter: StorageAdapter,
  staged: RestorableVault,
  ctx: InstallContext,
  options: { readonly replaceExisting: boolean },
): Promise<void> {
  if (!canCreateVault(ctx)) {
    throw new InstallGuardError();
  }
  assertMetaValid(staged.meta);
  const hasData = (await adapter.getMeta()) !== undefined || (await adapter.countRecords()) > 0;
  if (hasData && !options.replaceExisting) {
    throw new VaultExistsError();
  }
  await adapter.replaceVault(staged.meta, staged.records);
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
