import type { Bytes, EncryptedPayload } from '../crypto';

export interface EncryptedRecord {
  /** Nombre de colección (metadato, no dato de negocio). */
  readonly store: string;
  /** UUID. */
  readonly id: string;
  readonly iv: Bytes;
  readonly ciphertext: Bytes;
}

export type WriteOp =
  | { readonly type: 'put'; readonly record: EncryptedRecord }
  | { readonly type: 'delete'; readonly store: string; readonly id: string };

export interface VaultKdf {
  readonly name: 'PBKDF2';
  readonly hash: 'SHA-256';
  readonly iterations: number;
}

/** La meta de antes de R2c: los datos se cifran con la clave de la frase. Solo se lee para migrar. */
export interface VaultMetaV1 {
  readonly id: 'vault';
  readonly salt: Bytes;
  readonly kdf: VaultKdf;
  readonly cryptoVersion: 1;
  readonly verifier: EncryptedPayload;
}

/** La copia de la DEK que abre Face ID (R2d). Es de este dispositivo: no va en el backup. */
export interface FaceIdMeta {
  readonly credentialId: Bytes;
  /** Sal de la extensión PRF, nueva en cada activación. No es secreta. */
  readonly prfSalt: Bytes;
  readonly wrappedDek: EncryptedPayload;
}

/** R2c (docs/PLAN-R2cd.md §2.1): los datos se cifran con una DEK, envuelta con la frase. */
export interface VaultMetaV2 {
  readonly id: 'vault';
  /** Sal de PBKDF2. */
  readonly salt: Bytes;
  readonly kdf: VaultKdf;
  readonly cryptoVersion: 2;
  /** La DEK envuelta con la KEK de la frase (AAD `billetera/v2/meta/dek-frase`). */
  readonly wrappedDek: EncryptedPayload;
  /** Cifrado con la DEK. */
  readonly verifier: EncryptedPayload;
  readonly faceId?: FaceIdMeta;
}

export type VaultMeta = VaultMetaV1 | VaultMetaV2;

export interface StorageAdapter {
  getMeta(): Promise<VaultMeta | undefined>;
  /** Falla con `VaultExistsError` si ya hay meta. Nunca pisa. */
  initMeta(meta: VaultMeta): Promise<void>;
  countRecords(): Promise<number>;
  get(store: string, id: string): Promise<EncryptedRecord | undefined>;
  getAll(store: string): Promise<EncryptedRecord[]>;
  /** Todos los registros, de cualquier colección (para migrar). */
  getAllRecords(): Promise<EncryptedRecord[]>;
  /** Equivale a `transaction([put])`. */
  put(record: EncryptedRecord): Promise<void>;
  delete(store: string, id: string): Promise<void>;
  /** Atómica: todas o ninguna. Recibe operaciones ya cifradas (no se cifra adentro). */
  transaction(ops: readonly WriteOp[]): Promise<void>;
  /**
   * Reemplaza la meta y TODOS los registros en una sola operación atómica: si algo falla, el
   * dispositivo queda exactamente como estaba. Pisa sin mirar: solo la llama `restoreVault`.
   */
  replaceVault(meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void>;
  /**
   * Como `replaceVault`, pero solo si la meta guardada es igual a `expected`: si cambió (otra
   * pestaña), `VaultChangedError` sin escribir nada. Es la migración de R2c.
   */
  swapVault(expected: VaultMeta, meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void>;
  /** Reemplaza solo la meta, si la guardada es igual a `expected`; si no, `VaultChangedError`. */
  updateMeta(expected: VaultMeta, next: VaultMeta): Promise<void>;
  close(): void;
}
