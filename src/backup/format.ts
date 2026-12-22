// Formato del archivo de backup (docs/PLAN-F8.md §1). Puro: sin Dexie ni React.
import { UnsupportedDataVersionError } from '../app/errors';
import { IV_BYTES, KDF_HASH, MIN_KDF_ITERATIONS, SALT_BYTES, WRAPPED_DEK_BYTES, utf8Encode } from '../crypto';
import type { Bytes, EncryptedPayload } from '../crypto';
import { SETTINGS_ID, isLocalDate, isRecord } from '../domain';
import type { LocalDate } from '../domain';
import { isUuid } from '../storage/ids';
import { base64ToBytes, bytesToBase64 } from './base64';
import { BackupFormatError, CorruptBackupError, UnsupportedBackupFormatError } from './errors';

export const BACKUP_FORMAT = 'billetera-backup';
/** 1: con la clave de la frase (se sigue importando). 2: con la DEK envuelta (R2c). */
export const BACKUP_FORMAT_VERSION = 2;
export type BackupFormatVersion = 1 | 2;
/** Se chequea con `file.size`, antes de leer el archivo. */
export const MAX_BACKUP_BYTES = 32 * 1024 * 1024;
/** Un archivo con más iteraciones colgaría la app derivando la clave. */
export const MAX_BACKUP_KDF_ITERATIONS = 10_000_000;
/** El JSON del payload se rellena hasta un múltiplo de esto, en bytes UTF-8. */
export const PAD_BLOCK_BYTES = 16 * 1024;

const MAX_SALT_BYTES = 64;
/** El tag de AES-GCM: un ciphertext más corto no puede ser válido. */
const GCM_TAG_BYTES = 16;
const PAYLOAD_KIND = 'billetera-backup-payload';
/** Literales fijos por formato (no `aadFor`, que depende de `CRYPTO_VERSION`). */
const BACKUP_AAD: Record<BackupFormatVersion, string> = {
  1: 'billetera/v1/backup/format-1',
  2: 'billetera/v2/backup/format-2',
};

const ENVELOPE_KEYS: Record<BackupFormatVersion, readonly string[]> = {
  1: ['format', 'formatVersion', 'kdf', 'verifier', 'payload'],
  2: ['format', 'formatVersion', 'kdf', 'wrappedDek', 'verifier', 'payload'],
};
const KDF_KEYS = ['name', 'hash', 'iterations', 'salt'] as const;
const SEALED_KEYS = ['iv', 'ciphertext'] as const;
const PAYLOAD_KEYS = ['kind', 'dataVersion', 'exportedOn', 'collections', 'pad'] as const;

/**
 * Las colecciones que puede traer un backup: la única lista. Una colección nueva se agrega acá y en
 * `REQUIRED_SINCE`, y el compilador marca el resto (`sealBackup`). Ninguna se llama `backup`: el
 * nombre queda reservado para el AAD del payload.
 */
export const BACKUP_COLLECTIONS = [
  'settings',
  'accounts',
  'categories',
  'cards',
  'transactions',
  'cardPayments',
  'importRows',
  'recurringRules',
  'goals',
  'budgets',
  'credits',
] as const;
export type BackupCollection = (typeof BACKUP_COLLECTIONS)[number];

/** `dataVersion` desde la que cada colección es obligatoria. Antes es opcional. */
const REQUIRED_SINCE: Record<BackupCollection, number> = {
  settings: 1,
  accounts: 1,
  categories: 1,
  cards: 2, // F4a
  transactions: 1,
  cardPayments: 4, // F4c
  importRows: 5, // F9
  recurringRules: 6, // F5
  goals: 7, // F6
  budgets: 10, // F10
  credits: 11, // F11
};

export interface BackupKdf {
  readonly name: 'PBKDF2';
  readonly hash: typeof KDF_HASH;
  readonly iterations: number;
  readonly salt: Bytes;
}

/**
 * Formato 1: implica `cryptoVersion: 1`. PBKDF2-SHA256 → AES-GCM-256 con la frase en NFC; esa
 * clave cifra el payload y el verificador. Solo se lee: los backups nuevos son formato 2.
 */
export interface BackupEnvelopeV1 {
  readonly format: typeof BACKUP_FORMAT;
  readonly formatVersion: 1;
  readonly kdf: BackupKdf;
  /** Copia del verificador de la bóveda (AAD `billetera/v1/meta/verifier`). */
  readonly verifier: EncryptedPayload;
  /** `BackupPayload` cifrado con AAD `backupAad(1)`. */
  readonly payload: EncryptedPayload;
}

/**
 * Formato 2 (R2c): la clave de la frase solo desenvuelve la DEK, y la DEK cifra el verificador y el
 * payload. Lleva la DEK envuelta con la frase **del día del backup**. Nunca lleva la copia de Face ID.
 */
export interface BackupEnvelopeV2 {
  readonly format: typeof BACKUP_FORMAT;
  readonly formatVersion: 2;
  readonly kdf: BackupKdf;
  /** La DEK envuelta con la frase (AAD `billetera/v2/meta/dek-frase`). */
  readonly wrappedDek: EncryptedPayload;
  /** El verificador de la bóveda, cifrado con la DEK (AAD `billetera/v2/meta/verifier`). */
  readonly verifier: EncryptedPayload;
  /** `BackupPayload` cifrado con la DEK y AAD `backupAad(2)`. */
  readonly payload: EncryptedPayload;
}

export type BackupEnvelope = BackupEnvelopeV1 | BackupEnvelopeV2;

/**
 * Por colección, sus entidades. `settings` lleva exactamente 1, con `SETTINGS_ID`. Las que faltan
 * solo se aceptan antes de su `dataVersion` (`REQUIRED_SINCE`: `cards`, desde la 2).
 */
export type BackupPayloadCollections = Partial<Record<BackupCollection, readonly unknown[]>>;

/** Lo que va cifrado: todo, incluida la `dataVersion`. */
export interface BackupPayload {
  readonly kind: typeof PAYLOAD_KIND;
  /** Igual a `settings.dataVersion`. */
  readonly dataVersion: number;
  /** Hoy, en Buenos Aires. */
  readonly exportedOn: LocalDate;
  readonly collections: BackupPayloadCollections;
  /** Solo espacios. */
  readonly pad: string;
}

/** Una entidad tal como vino en el backup: todavía sin pasar por el parser de su colección. */
export type BackupEntity = Readonly<Record<string, unknown>> & { readonly id: string };

export interface ParsedPayload {
  readonly dataVersion: number;
  readonly exportedOn: LocalDate;
  /** Solo las colecciones presentes, en el orden de `BACKUP_COLLECTIONS`. */
  readonly collections: ReadonlyMap<BackupCollection, readonly BackupEntity[]>;
}

export function backupAad(version: BackupFormatVersion = BACKUP_FORMAT_VERSION): Bytes {
  return utf8Encode(BACKUP_AAD[version]);
}

export function backupFileName(today: LocalDate): string {
  return `billetera-backup-${today}.json`;
}

function malformed(): never {
  throw new BackupFormatError('malformed');
}

function corrupt(): never {
  throw new CorruptBackupError();
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function readBytes(value: unknown, min: number, max: number): Bytes {
  if (typeof value !== 'string') malformed();
  let bytes: Bytes;
  try {
    bytes = base64ToBytes(value);
  } catch {
    malformed();
  }
  if (bytes.length < min || bytes.length > max) malformed();
  return bytes;
}

function readSealed(value: unknown, minCiphertext = GCM_TAG_BYTES, maxCiphertext = Number.POSITIVE_INFINITY): EncryptedPayload {
  if (!isRecord(value) || !hasExactKeys(value, SEALED_KEYS)) malformed();
  return {
    iv: readBytes(value['iv'], IV_BYTES, IV_BYTES),
    ciphertext: readBytes(value['ciphertext'], minCiphertext, maxCiphertext),
  };
}

function sealedToJson(sealed: EncryptedPayload): { iv: string; ciphertext: string } {
  return { iv: bytesToBase64(sealed.iv), ciphertext: bytesToBase64(sealed.ciphertext) };
}

/** El texto del archivo: el sobre en JSON, con base64 estándar. */
export function serializeEnvelope(envelope: BackupEnvelope): string {
  const kdf = {
    name: envelope.kdf.name,
    hash: envelope.kdf.hash,
    iterations: envelope.kdf.iterations,
    salt: bytesToBase64(envelope.kdf.salt),
  };
  const head = { format: envelope.format, formatVersion: envelope.formatVersion, kdf };
  const json =
    envelope.formatVersion === 1
      ? { ...head, verifier: sealedToJson(envelope.verifier), payload: sealedToJson(envelope.payload) }
      : {
          ...head,
          wrappedDek: sealedToJson(envelope.wrappedDek),
          verifier: sealedToJson(envelope.verifier),
          payload: sealedToJson(envelope.payload),
        };
  return JSON.stringify(json, null, 2);
}

/**
 * Valida el sobre: la forma exacta, la versión y los límites, todo antes de derivar la clave.
 * `formatVersion` mayor → `UnsupportedBackupFormatError`; cualquier otra falla →
 * `BackupFormatError('malformed')`.
 */
export function parseEnvelope(text: string): BackupEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    malformed();
  }
  if (!isRecord(value) || value['format'] !== BACKUP_FORMAT) malformed();
  // La versión va antes que la forma: un formato nuevo puede tener otras claves.
  const version = value['formatVersion'];
  if (typeof version === 'number' && Number.isSafeInteger(version) && version > BACKUP_FORMAT_VERSION) {
    throw new UnsupportedBackupFormatError();
  }
  if (version !== 1 && version !== 2) malformed();
  if (!hasExactKeys(value, ENVELOPE_KEYS[version])) malformed();

  const kdf = value['kdf'];
  if (!isRecord(kdf) || !hasExactKeys(kdf, KDF_KEYS)) malformed();
  if (kdf['name'] !== 'PBKDF2' || kdf['hash'] !== KDF_HASH) malformed();
  const iterations = kdf['iterations'];
  if (!isIntegerIn(iterations, MIN_KDF_ITERATIONS, MAX_BACKUP_KDF_ITERATIONS)) malformed();

  const parsedKdf: BackupKdf = {
    name: 'PBKDF2',
    hash: KDF_HASH,
    iterations,
    salt: readBytes(kdf['salt'], SALT_BYTES, MAX_SALT_BYTES),
  };
  const verifier = readSealed(value['verifier']);
  const payload = readSealed(value['payload']);
  if (version === 1) return { format: BACKUP_FORMAT, formatVersion: 1, kdf: parsedKdf, verifier, payload };
  return {
    format: BACKUP_FORMAT,
    formatVersion: 2,
    kdf: parsedKdf,
    wrappedDek: readSealed(value['wrappedDek'], WRAPPED_DEK_BYTES, WRAPPED_DEK_BYTES),
    verifier,
    payload,
  };
}

/**
 * Agrega `pad` (espacios) hasta que el JSON mida un múltiplo de `PAD_BLOCK_BYTES` en UTF-8.
 * `encrypt` vuelve a hacer `JSON.stringify` del mismo objeto: da el mismo texto, y un espacio
 * ocupa un byte, así que el largo se calcula con `pad: ''` y se completa.
 */
export function padPayload(payload: Omit<BackupPayload, 'pad'>): BackupPayload {
  const base = utf8Encode(JSON.stringify({ ...payload, pad: '' })).length;
  const missing = (PAD_BLOCK_BYTES - (base % PAD_BLOCK_BYTES)) % PAD_BLOCK_BYTES;
  return { ...payload, pad: ' '.repeat(missing) };
}

function parseCollection(name: BackupCollection, value: unknown): BackupEntity[] {
  if (!Array.isArray(value)) corrupt();
  const seen = new Set<string>();
  return value.map((item: unknown): BackupEntity => {
    if (!isRecord(item)) corrupt();
    const id = item['id'];
    // IndexedDB pisaría sin avisar un id repetido.
    if (typeof id !== 'string' || !isUuid(id) || seen.has(id)) corrupt();
    seen.add(id);
    if (name === 'settings' && id !== SETTINGS_ID) corrupt();
    return { ...item, id };
  });
}

function isKnownCollection(name: string): name is BackupCollection {
  return BACKUP_COLLECTIONS.some((known) => known === name);
}

/**
 * Valida el payload descifrado, antes de tocar cualquier almacenamiento. Las entidades se validan
 * después con los parsers de cada colección (el mismo `load()` del desbloqueo).
 * `dataVersion` mayor que `supportedDataVersion` → `UnsupportedDataVersionError`; cualquier otra
 * falla → `CorruptBackupError`.
 */
export function parsePayload(value: unknown, supportedDataVersion: number): ParsedPayload {
  if (!isRecord(value) || value['kind'] !== PAYLOAD_KIND) corrupt();
  const dataVersion = value['dataVersion'];
  if (!isIntegerIn(dataVersion, 1, Number.MAX_SAFE_INTEGER)) corrupt();
  // Antes de la forma: una versión nueva puede traer otras colecciones.
  if (dataVersion > supportedDataVersion) throw new UnsupportedDataVersionError();
  if (!hasExactKeys(value, PAYLOAD_KEYS)) corrupt();

  const exportedOn = value['exportedOn'];
  if (typeof exportedOn !== 'string' || !isLocalDate(exportedOn)) corrupt();
  const pad = value['pad'];
  if (typeof pad !== 'string' || !/^ *$/.test(pad)) corrupt();

  const raw = value['collections'];
  if (!isRecord(raw)) corrupt();
  if (!Object.keys(raw).every(isKnownCollection)) corrupt();

  const collections = new Map<BackupCollection, readonly BackupEntity[]>();
  for (const name of BACKUP_COLLECTIONS) {
    if (!Object.hasOwn(raw, name)) {
      if (dataVersion >= REQUIRED_SINCE[name]) corrupt();
      continue;
    }
    collections.set(name, parseCollection(name, raw[name]));
  }

  // Sin `settings`, `load()` sembraría lo por defecto y un backup vacío pasaría por una bóveda nueva.
  const settings = collections.get('settings') ?? [];
  const [marker] = settings;
  if (settings.length !== 1 || marker?.['dataVersion'] !== dataVersion) corrupt();

  return { dataVersion, exportedOn, collections };
}
