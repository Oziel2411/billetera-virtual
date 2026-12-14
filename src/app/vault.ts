import {
  DecryptionError,
  IV_BYTES,
  KDF_HASH,
  KDF_ITERATIONS,
  MIN_KDF_ITERATIONS,
  PRF_SALT_BYTES,
  MIN_PASSPHRASE_CODEPOINTS,
  SALT_BYTES,
  WRAPPED_DEK_BYTES,
  WeakPassphraseError,
  aadFor,
  checkVerifier,
  createVerifier,
  decrypt,
  deriveFaceIdKek,
  deriveKey,
  encrypt,
  generateDek,
  generateSalt,
  passphraseLength,
  unwrapDek,
  wrapDek,
} from '../crypto';
import type { Bytes, EncryptedPayload } from '../crypto';
import { MemoryAdapter, VaultExistsError } from '../storage';
import type { EncryptedRecord, StorageAdapter, VaultMeta, VaultMetaV1, VaultMetaV2, WriteOp } from '../storage';
import {
  CorruptDataError,
  FaceIdMismatchError,
  InstallGuardError,
  InvalidVaultError,
  NoVaultError,
  WrongPassphraseError,
} from './errors';
import { canCreateVault } from './install-guard';
import type { InstallContext } from './install-guard';
import { VaultStore } from './vault-store';

/** El tag de AES-GCM: un ciphertext más corto no puede ser válido. */
const GCM_TAG_BYTES = 16;
const MAX_CREDENTIAL_ID_BYTES = 1023;

function assertPassphraseStrong(passphrase: string): void {
  if (passphraseLength(passphrase) < MIN_PASSPHRASE_CODEPOINTS) {
    throw new WeakPassphraseError(MIN_PASSPHRASE_CODEPOINTS);
  }
}

/** Una DEK nueva envuelta con la KEK de la frase, y la copia no extraíble para la sesión. */
export async function wrapNewDek(kek: CryptoKey): Promise<{ wrappedDek: EncryptedPayload; key: CryptoKey }> {
  // La DEK extraíble vive solo en esta función (docs/PLAN-R2cd.md, T3).
  const dek = await generateDek();
  const wrappedDek = await wrapDek(dek, kek, 'frase');
  const key = await unwrapDek(wrappedDek, kek, 'frase', false);
  return { wrappedDek, key };
}

/**
 * Crea la bóveda (siempre v2). La guardia de instalación se aplica acá, no solo en la UI.
 * Nunca pisa una bóveda existente ni se crea sobre registros huérfanos. Devuelve la DEK no extraíble.
 */
export async function createVault(
  adapter: StorageAdapter,
  passphrase: string,
  ctx: InstallContext,
): Promise<CryptoKey> {
  if (!canCreateVault(ctx)) {
    throw new InstallGuardError();
  }
  assertPassphraseStrong(passphrase);
  if ((await adapter.getMeta()) !== undefined) {
    throw new VaultExistsError();
  }
  if ((await adapter.countRecords()) > 0) {
    throw new VaultExistsError('Hay datos sin bóveda en este dispositivo. No se crea una nueva.');
  }
  const salt = generateSalt();
  const kek = await deriveKey(passphrase, salt, KDF_ITERATIONS, ['wrapKey', 'unwrapKey']);
  const { wrappedDek, key } = await wrapNewDek(kek);
  await adapter.initMeta({
    id: 'vault',
    salt,
    kdf: { name: 'PBKDF2', hash: KDF_HASH, iterations: KDF_ITERATIONS },
    cryptoVersion: 2,
    wrappedDek,
    verifier: await createVerifier(key, 2),
  });
  return key;
}

function isBytes(value: unknown, min: number, max: number): boolean {
  return value instanceof Uint8Array && value.length >= min && value.length <= max;
}

function isSealed(value: unknown, minCiphertext: number, maxCiphertext: number): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const sealed = value as Partial<Record<keyof EncryptedPayload, unknown>>;
  return isBytes(sealed.iv, IV_BYTES, IV_BYTES) && isBytes(sealed.ciphertext, minCiphertext, maxCiphertext);
}

/**
 * La meta viene del disco o de un backup: puede estar adulterada aunque el tipo diga otra cosa.
 * Nunca se restaura ni se abre una meta que no cumpla el formato de su versión.
 */
export function assertMetaValid(meta: VaultMeta): void {
  const version: number = meta.cryptoVersion;
  const name: string = meta.kdf.name;
  const hash: string = meta.kdf.hash;
  const iterations: number = meta.kdf.iterations;
  if (
    (version !== 1 && version !== 2) ||
    name !== 'PBKDF2' ||
    hash !== KDF_HASH ||
    !Number.isInteger(iterations) ||
    iterations < MIN_KDF_ITERATIONS ||
    !isBytes(meta.salt, SALT_BYTES, Number.POSITIVE_INFINITY) ||
    !isSealed(meta.verifier, GCM_TAG_BYTES, Number.POSITIVE_INFINITY)
  ) {
    throw new InvalidVaultError();
  }
  if (meta.cryptoVersion === 1) return;
  if (!isSealed(meta.wrappedDek, WRAPPED_DEK_BYTES, WRAPPED_DEK_BYTES)) throw new InvalidVaultError();
  const faceId: unknown = meta.faceId;
  if (faceId === undefined) return;
  if (typeof faceId !== 'object' || faceId === null) throw new InvalidVaultError();
  const copy = faceId as Partial<Record<'credentialId' | 'prfSalt' | 'wrappedDek', unknown>>;
  if (
    !isBytes(copy.credentialId, 1, MAX_CREDENTIAL_ID_BYTES) ||
    !isBytes(copy.prfSalt, PRF_SALT_BYTES, PRF_SALT_BYTES) ||
    !isSealed(copy.wrappedDek, WRAPPED_DEK_BYTES, WRAPPED_DEK_BYTES)
  ) {
    throw new InvalidVaultError();
  }
}

/** La DEK desenvuelta tiene que abrir el verificador: si no, la meta está dañada. */
export async function assertDekMatches(meta: VaultMetaV2, key: CryptoKey): Promise<void> {
  if (!(await checkVerifier(key, meta.verifier, 2))) throw new InvalidVaultError();
}

/**
 * Desenvuelve la DEK con la frase. `WrongPassphraseError` si no desenvuelve (no se puede
 * distinguir de una copia dañada); `InvalidVaultError` si desenvuelve pero no abre el verificador.
 * `extractable` solo para volver a envolverla, dentro de una función (T3).
 */
async function openWithPassphrase(meta: VaultMetaV2, passphrase: string, extractable: boolean): Promise<CryptoKey> {
  const kek = await deriveKey(passphrase, meta.salt, meta.kdf.iterations, ['unwrapKey']);
  let key: CryptoKey;
  try {
    key = await unwrapDek(meta.wrappedDek, kek, 'frase', extractable);
  } catch (error) {
    if (error instanceof DecryptionError) throw new WrongPassphraseError();
    throw error;
  }
  await assertDekMatches(meta, key);
  return key;
}

/** Lo que se escribe al restaurar: la meta del backup y los registros que pasaron la validación. */
export interface RestorableVault {
  readonly meta: VaultMetaV2;
  readonly records: readonly EncryptedRecord[];
}

/**
 * Restaura un backup ya validado (`stageBackup`). Escribe exactamente esos bytes, sin volver a
 * cifrar: lo validado es lo escrito.
 * 1. Guardia de instalación, como `createVault`: restaurar crea una bóveda.
 * 2. Si hay meta o registros (aunque sean huérfanos) y `replaceExisting` no es `true`,
 *    `VaultExistsError` sin escribir nada. Solo el checkbox de la confirmación lo pone en `true`.
 * 3. `replaceVault`: atómica. Si falla, el dispositivo queda como estaba. La meta del backup no
 *    trae la copia de Face ID: restaurar la apaga (decisión 4).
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
  // Viene de un archivo: el tipo puede mentir.
  const version: number = staged.meta.cryptoVersion;
  if (version !== 2 || staged.meta.faceId !== undefined) throw new InvalidVaultError();
  const hasData = (await adapter.getMeta()) !== undefined || (await adapter.countRecords()) > 0;
  if (hasData && !options.replaceExisting) {
    throw new VaultExistsError();
  }
  await adapter.replaceVault(staged.meta, staged.records);
}

export interface UnlockOptions {
  /** Se llama si la bóveda es v1, después de comprobar la frase y antes de migrar. */
  readonly onMigrating?: () => void;
}

/** Abre la bóveda con la frase. Si es v1, la migra antes (docs/PLAN-R2cd.md §2.3). */
export async function unlockVault(
  adapter: StorageAdapter,
  passphrase: string,
  options: UnlockOptions = {},
): Promise<CryptoKey> {
  const meta = await adapter.getMeta();
  if (meta === undefined) {
    throw new NoVaultError();
  }
  assertMetaValid(meta);
  if (meta.cryptoVersion === 1) return migrateVault(adapter, meta, passphrase, options.onMigrating);
  return openWithPassphrase(meta, passphrase, false);
}

/**
 * Migración v1 → v2, una sola vez, al desbloquear (§2.3). Todo el cifrado se hace en memoria y se
 * valida con `VaultStore.load()`; después, una sola escritura condicionada a que la meta no haya
 * cambiado. Si cualquier registro falla, `CorruptDataError` y no se escribe nada: sigue v1.
 */
async function migrateVault(
  adapter: StorageAdapter,
  meta: VaultMetaV1,
  passphrase: string,
  onMigrating: (() => void) | undefined,
): Promise<CryptoKey> {
  // Una sola derivación: descifra lo v1 y envuelve la DEK nueva (T4).
  const kek = await deriveKey(passphrase, meta.salt, meta.kdf.iterations, ['decrypt', 'wrapKey', 'unwrapKey']);
  if (!(await checkVerifier(kek, meta.verifier, 1))) throw new WrongPassphraseError();
  onMigrating?.();

  const records = await adapter.getAllRecords();
  const { wrappedDek, key } = await wrapNewDek(kek);
  const next: VaultMetaV2 = {
    id: 'vault',
    salt: meta.salt,
    kdf: meta.kdf,
    cryptoVersion: 2,
    wrappedDek,
    verifier: await createVerifier(key, 2),
  };

  const memory = new MemoryAdapter();
  await memory.initMeta(next);
  const ops: WriteOp[] = [];
  for (const record of records) {
    let value: unknown;
    try {
      value = await decrypt(kek, record, aadFor(record.store, record.id, 1));
    } catch (error) {
      if (error instanceof DecryptionError) throw new CorruptDataError(record.store);
      throw error;
    }
    const sealed = await encrypt(key, value, aadFor(record.store, record.id, 2));
    ops.push({ type: 'put', record: { store: record.store, id: record.id, ...sealed } });
  }
  await memory.transaction(ops);
  // La misma validación que el desbloqueo: parsers y migración de `dataVersion`, en memoria.
  await new VaultStore(memory, key).load();
  await adapter.swapVault(meta, next, memory.dump());
  return key;
}

/**
 * Cambia la frase (§2.6): vuelve a envolver la misma DEK con una KEK nueva y una sal nueva.
 * No vuelve a cifrar los datos. Conserva el verificador y la copia de Face ID.
 */
export async function changePassphrase(
  adapter: StorageAdapter,
  current: string,
  next: string,
): Promise<void> {
  assertPassphraseStrong(next);
  const meta = await adapter.getMeta();
  if (meta === undefined) throw new NoVaultError();
  assertMetaValid(meta);
  if (meta.cryptoVersion !== 2) throw new InvalidVaultError();
  const dek = await openWithPassphrase(meta, current, true);
  const salt = generateSalt();
  const kek = await deriveKey(next, salt, KDF_ITERATIONS, ['wrapKey']);
  const wrappedDek = await wrapDek(dek, kek, 'frase');
  await adapter.updateMeta(meta, {
    ...meta,
    salt,
    kdf: { name: 'PBKDF2', hash: KDF_HASH, iterations: KDF_ITERATIONS },
    wrappedDek,
  });
}

/** Lo que necesita el panel de acceso para pedir Face ID, con la bóveda cerrada. No es secreto. */
export interface FaceIdInfo {
  readonly credentialId: Bytes;
  readonly prfSalt: Bytes;
}

/** La passkey creada y la KEK que salió de su PRF (R2d §3.1, pasos 1 y 2), lista para activar. */
export interface FaceIdEnrollment extends FaceIdInfo {
  /** HKDF sobre la salida PRF: no extraíble, solo envuelve y desenvuelve. */
  readonly kek: CryptoKey;
}

async function currentMetaV2(adapter: StorageAdapter): Promise<VaultMetaV2> {
  const meta = await adapter.getMeta();
  if (meta === undefined) throw new NoVaultError();
  assertMetaValid(meta);
  if (meta.cryptoVersion !== 2) throw new InvalidVaultError();
  return meta;
}

/** `null` si Face ID no está activado (o la bóveda es v1, que todavía no se migró). */
export async function readFaceIdInfo(adapter: StorageAdapter): Promise<FaceIdInfo | null> {
  const meta = await adapter.getMeta();
  if (meta === undefined || meta.cryptoVersion !== 2 || meta.faceId === undefined) return null;
  assertMetaValid(meta);
  return { credentialId: meta.faceId.credentialId, prfSalt: meta.faceId.prfSalt };
}

/**
 * Activa Face ID (R2d §3.1, paso 3): la frase desenvuelve la DEK (extraíble solo acá) y la KEK de
 * Face ID la envuelve en una segunda copia. Antes de escribir, comprueba que esa copia abra.
 */
export async function enableFaceId(
  adapter: StorageAdapter,
  passphrase: string,
  enrollment: FaceIdEnrollment,
): Promise<void> {
  if (enrollment.prfSalt.length !== PRF_SALT_BYTES || enrollment.credentialId.length === 0) {
    throw new InvalidVaultError();
  }
  const meta = await currentMetaV2(adapter);
  const dek = await openWithPassphrase(meta, passphrase, true);
  const wrappedDek = await wrapDek(dek, enrollment.kek, 'faceid');
  await assertDekMatches(meta, await unwrapDek(wrappedDek, enrollment.kek, 'faceid', false));
  const next: VaultMetaV2 = {
    ...meta,
    faceId: { credentialId: enrollment.credentialId, prfSalt: enrollment.prfSalt, wrappedDek },
  };
  assertMetaValid(next);
  await adapter.updateMeta(meta, next);
}

/**
 * Entra con la salida PRF de Face ID (§3.2). `FaceIdMismatchError` si la passkey no es la activada
 * o la copia no desenvuelve; `InvalidVaultError` si desenvuelve pero no abre el verificador.
 */
export async function unlockVaultWithFaceId(
  adapter: StorageAdapter,
  prfOutput: Bytes,
  credentialId: Bytes,
): Promise<CryptoKey> {
  const meta = await currentMetaV2(adapter);
  const faceId = meta.faceId;
  if (faceId === undefined || !sameBytes(faceId.credentialId, credentialId)) throw new FaceIdMismatchError();
  const kek = await deriveFaceIdKek(prfOutput);
  let key: CryptoKey;
  try {
    key = await unwrapDek(faceId.wrappedDek, kek, 'faceid', false);
  } catch (error) {
    if (error instanceof DecryptionError) throw new FaceIdMismatchError();
    throw error;
  }
  await assertDekMatches(meta, key);
  return key;
}

/** Desactiva Face ID (§3.3): borra la copia. No pide la frase (decisión 4). */
export async function disableFaceId(adapter: StorageAdapter): Promise<void> {
  const meta = await currentMetaV2(adapter);
  if (meta.faceId === undefined) return;
  const next: VaultMetaV2 = {
    id: meta.id,
    salt: meta.salt,
    kdf: meta.kdf,
    cryptoVersion: 2,
    wrappedDek: meta.wrappedDek,
    verifier: meta.verifier,
  };
  await adapter.updateMeta(meta, next);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
