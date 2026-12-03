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

export interface VaultMeta {
  readonly id: 'vault';
  readonly salt: Bytes;
  readonly kdf: {
    readonly name: 'PBKDF2';
    readonly hash: 'SHA-256';
    readonly iterations: number;
  };
  readonly cryptoVersion: 1;
  readonly verifier: EncryptedPayload;
}

export interface StorageAdapter {
  getMeta(): Promise<VaultMeta | undefined>;
  /** Falla con `VaultExistsError` si ya hay meta. Nunca pisa. */
  initMeta(meta: VaultMeta): Promise<void>;
  countRecords(): Promise<number>;
  get(store: string, id: string): Promise<EncryptedRecord | undefined>;
  getAll(store: string): Promise<EncryptedRecord[]>;
  /** Equivale a `transaction([put])`. */
  put(record: EncryptedRecord): Promise<void>;
  delete(store: string, id: string): Promise<void>;
  /** Atómica: todas o ninguna. Recibe operaciones ya cifradas (no se cifra adentro). */
  transaction(ops: readonly WriteOp[]): Promise<void>;
  close(): void;
}
