// Armar, verificar y validar backups (docs/PLAN-F8.md §2 y §3). La clave la pasa la sesión:
// este módulo nunca la guarda.
import {
  BACKUP_COLLECTIONS,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BackupFormatError,
  BackupSelfCheckError,
  CorruptBackupError,
  MAX_BACKUP_BYTES,
  backupAad,
  backupFileName,
  padPayload,
  parseEnvelope,
  parsePayload,
  serializeEnvelope,
} from '../backup';
import type { BackupCollection, BackupEntity, BackupEnvelope, BackupPayloadCollections } from '../backup';
import { CRYPTO_VERSION, DecryptionError, checkVerifier, decrypt, deriveKey, encrypt } from '../crypto';
import { InvalidEntityError, addDays, compareDates, isRecord, readString } from '../domain';
import type { LocalDate } from '../domain';
import { EncryptedRepo, MemoryAdapter } from '../storage';
import type { EncryptedRecord, VaultMeta, WriteOp } from '../storage';
import { CorruptDataError, InvalidVaultError, WrongPassphraseError } from './errors';
import { assertMetaValid } from './vault';
import { DATA_VERSION, VaultStore } from './vault-store';
import type { VaultExport } from './vault-store';

/** Lo que hay en el dispositivo antes de restaurar. `'orphans'`: registros sin meta. */
export type DeviceState = 'empty' | 'orphans' | 'vault';

export interface BackupCounts {
  readonly accounts: number;
  readonly categories: number;
  readonly cards: number;
  readonly transactions: number;
}

/** Resumen de un backup validado: sin datos de negocio, solo fecha y cantidades. */
export interface BackupSummary {
  readonly exportedOn: LocalDate;
  /** La del backup, antes de migrar. */
  readonly dataVersion: number;
  readonly counts: BackupCounts;
  readonly lastTransactionOn: LocalDate | null;
}

/** Lo que la UI recibe al validar un backup: el resumen y el estado del dispositivo. */
export interface StagedSummary extends BackupSummary {
  readonly device: DeviceState;
  /** Movimientos del dispositivo, si la bóveda está abierta; `null` si no se sabe. */
  readonly deviceTransactions: number | null;
}

/**
 * Un backup validado entero, listo para escribir. Tiene la clave derivada: vive solo en un ref
 * de la sesión, nunca en la UI.
 */
export interface StagedBackup {
  readonly meta: VaultMeta;
  /** Los registros del `MemoryAdapter` después de la migración, tal cual: es lo que se escribe. */
  readonly records: readonly EncryptedRecord[];
  readonly key: CryptoKey;
  /** El store del staging, sobre el `MemoryAdapter`. */
  readonly store: VaultStore;
  readonly summary: BackupSummary;
}

/** Un backup recién armado y verificado, para compartir o descargar. Solo tiene datos cifrados. */
export interface PreparedBackup {
  readonly file: File;
  readonly transactions: number;
  readonly cards: number;
}

/** Lo único que se usa del archivo elegido: el tamaño se mira antes de leerlo. */
export type BackupSource = Pick<Blob, 'size' | 'text'>;

function collectionOf(data: VaultExport, name: BackupCollection): readonly unknown[] {
  switch (name) {
    case 'settings':
      return [data.settings];
    case 'accounts':
      return data.accounts;
    case 'categories':
      return data.categories;
    case 'cards':
      return data.cards;
    case 'transactions':
      return data.transactions;
    case 'cardPayments':
      return data.cardPayments;
    default: {
      const _exhaustive: never = name;
      return _exhaustive;
    }
  }
}

/**
 * Arma el archivo con la clave y la meta de la bóveda (decisión 1: misma frase, mismo salt).
 * No deriva nada: tarda milisegundos. `today` es la fecha del nombre y de `exportedOn`.
 */
export async function sealBackup(
  data: VaultExport,
  key: CryptoKey,
  meta: VaultMeta,
  today: LocalDate,
): Promise<File> {
  const collections: Partial<Record<BackupCollection, readonly unknown[]>> = {};
  for (const name of BACKUP_COLLECTIONS) {
    collections[name] = collectionOf(data, name);
  }
  const payloadCollections: BackupPayloadCollections = collections;
  const payload = padPayload({
    kind: 'billetera-backup-payload',
    dataVersion: data.settings.dataVersion,
    exportedOn: today,
    collections: payloadCollections,
  });
  const envelope: BackupEnvelope = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    kdf: {
      name: meta.kdf.name,
      hash: meta.kdf.hash,
      iterations: meta.kdf.iterations,
      salt: meta.salt,
    },
    verifier: meta.verifier,
    payload: await encrypt(key, payload, backupAad()),
  };
  return new File([serializeEnvelope(envelope)], backupFileName(today), { type: 'application/json' });
}

function envelopeMeta(envelope: BackupEnvelope): VaultMeta {
  const meta: VaultMeta = {
    id: 'vault',
    salt: envelope.kdf.salt,
    kdf: { name: envelope.kdf.name, hash: envelope.kdf.hash, iterations: envelope.kdf.iterations },
    cryptoVersion: CRYPTO_VERSION,
    verifier: envelope.verifier,
  };
  try {
    assertMetaValid(meta);
  } catch (error) {
    if (error instanceof InvalidVaultError) throw new BackupFormatError('malformed');
    throw error;
  }
  return meta;
}

function parseEntity(value: unknown): BackupEntity {
  if (!isRecord(value)) throw new InvalidEntityError('backup', 'root');
  return { ...value, id: readString(value, 'backup', 'id') };
}

function summarize(store: VaultStore, exportedOn: LocalDate, dataVersion: number): BackupSummary {
  const { accounts, categories, cards, transactions } = store.getSnapshot();
  let lastTransactionOn: LocalDate | null = null;
  for (const tx of transactions) {
    if (lastTransactionOn === null || compareDates(tx.date, lastTransactionOn) > 0) lastTransactionOn = tx.date;
  }
  return {
    exportedOn,
    dataVersion,
    counts: {
      accounts: accounts.length,
      categories: categories.length,
      cards: cards.length,
      transactions: transactions.length,
    },
    lastTransactionOn,
  };
}

/** Pasos 4 a 9 del pipeline (§3), con la clave ya derivada. No escribe en ningún almacenamiento real. */
async function stageEnvelope(envelope: BackupEnvelope, meta: VaultMeta, key: CryptoKey): Promise<StagedBackup> {
  // 4. La frase: distingue "no abre este backup" de "el archivo está dañado".
  let opens: boolean;
  try {
    opens = await checkVerifier(key, meta.verifier);
  } catch (error) {
    throw new CorruptBackupError(error);
  }
  if (!opens) throw new WrongPassphraseError();

  // 5. El payload: con la frase correcta, si no descifra es que el archivo cambió.
  let plain: unknown;
  try {
    plain = await decrypt(key, envelope.payload, backupAad());
  } catch (error) {
    if (error instanceof DecryptionError) throw new CorruptBackupError(error);
    throw error;
  }

  // 6. La forma del payload, antes de tocar cualquier almacenamiento.
  const parsed = parsePayload(plain, DATA_VERSION);

  // 7. Staging en memoria: cada entidad con IV nuevo y el AAD de su colección y su id.
  const memory = new MemoryAdapter();
  await memory.initMeta(meta);
  const ops: WriteOp[] = [];
  for (const [name, entities] of parsed.collections) {
    const repo = new EncryptedRepo(memory, key, name, parseEntity);
    for (const entity of entities) ops.push(await repo.preparePut(entity));
  }
  await memory.transaction(ops);

  // 8. La misma validación que el desbloqueo: parsers, versión y migración de `settings`.
  const store = new VaultStore(memory, key);
  try {
    await store.load();
  } catch (error) {
    if (error instanceof CorruptDataError) throw new CorruptBackupError(error);
    throw error;
  }

  // 9. Lo validado es lo escrito: los registros quedan tal cual, después de la migración.
  return {
    meta,
    records: memory.dump(),
    key,
    store,
    summary: summarize(store, parsed.exportedOn, parsed.dataVersion),
  };
}

/**
 * Valida un backup entero con la frase, sin escribir nada fuera de la memoria (§3, pasos 1 a 9).
 * Lee el archivo con `text()`, nunca con `fetch` sobre una URL `blob:` (la CSP lo bloquearía).
 */
export async function stageBackup(file: BackupSource, passphrase: string): Promise<StagedBackup> {
  // 1. El tamaño, antes de leer.
  if (file.size > MAX_BACKUP_BYTES) throw new BackupFormatError('too-large');
  const text = await file.text();
  // 2. El sobre: forma, versión y límites, antes de derivar.
  const envelope = parseEnvelope(text);
  const meta = envelopeMeta(envelope);
  // 3. La clave, con la frase en NFC.
  const key = await deriveKey(passphrase, meta.salt, meta.kdf.iterations);
  return stageEnvelope(envelope, meta, key);
}

/** El mismo pipeline sin el KDF: el verificador se chequea igual con `key`. */
export async function stageBackupWithKey(text: string, key: CryptoKey): Promise<StagedBackup> {
  const envelope = parseEnvelope(text);
  return stageEnvelope(envelope, envelopeMeta(envelope), key);
}

function sortedIds(items: readonly { readonly id: string }[]): string {
  return JSON.stringify(items.map((item) => item.id).sort());
}

/**
 * Verifica un backup recién armado antes de ofrecerlo: corre la importación (sin KDF) y compara
 * los ids de cada colección con los exportados. Cualquier diferencia → `BackupSelfCheckError`.
 */
export async function verifySealed(file: BackupSource, key: CryptoKey, data: VaultExport): Promise<void> {
  let restored: VaultExport;
  try {
    const staged = await stageBackupWithKey(await file.text(), key);
    restored = await staged.store.exportData();
  } catch (error) {
    throw new BackupSelfCheckError(error);
  }
  for (const name of BACKUP_COLLECTIONS) {
    const expected = sortedIds(collectionOf(data, name).map(parseEntity));
    const actual = sortedIds(collectionOf(restored, name).map(parseEntity));
    if (expected !== actual) throw new BackupSelfCheckError();
  }
}

/**
 * Después de restaurar: el archivo restaurado es un backup válido de exactamente estos datos, del
 * día en que se exportó. Devuelve la fecha a guardar como `lastBackupOn`, o `null` si no hay que
 * cambiar nada. Solo avanza la fecha, nunca la atrasa, y nunca pasa de hoy (un reloj mal puesto en
 * el dispositivo que exportó no puede apagar el aviso).
 */
export function restoredBackupDate(
  current: LocalDate | null,
  exportedOn: LocalDate,
  today: LocalDate,
): LocalDate | null {
  const date = compareDates(exportedOn, today) > 0 ? today : exportedOn;
  if (current !== null && compareDates(current, date) >= 0) return null;
  return date;
}

/**
 * Recordatorio de backup: `'due'` si pasaron más de 7 días desde el último. Si sumar 7 días sale
 * del rango de fechas (fines de 2100), `'ok'`: hoy no puede ser posterior.
 */
export function backupReminder(lastBackupOn: LocalDate | null, today: LocalDate): 'never' | 'due' | 'ok' {
  if (lastBackupOn === null) return 'never';
  const limit = addDays(lastBackupOn, 7);
  if (limit === null) return 'ok';
  return compareDates(today, limit) > 0 ? 'due' : 'ok';
}
