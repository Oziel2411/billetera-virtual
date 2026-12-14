import { VaultChangedError, VaultExistsError } from './errors';
import { sameMeta } from './meta-equal';
import type { EncryptedRecord, StorageAdapter, VaultMeta, WriteOp } from './types';

/** Como IndexedDB: la falla llega como rechazo, con un `Error` (`DataCloneError` es un `DOMException`). */
function reject(error: unknown): Promise<never> {
  return Promise.reject(error instanceof Error ? error : new Error('Falla del almacenamiento en memoria.'));
}

function keyOf(store: string, id: string): string {
  return JSON.stringify([store, id]);
}

/**
 * `StorageAdapter` en memoria, para armar y validar un backup antes de tocar IndexedDB.
 * Guarda y devuelve copias con `structuredClone`: nadie puede mutar lo guardado y, como
 * IndexedDB, rechaza lo que no se puede clonar (`DataCloneError`). `transaction` y
 * `replaceVault` arman el estado nuevo aparte y lo reemplazan al final: todo o nada.
 */
export class MemoryAdapter implements StorageAdapter {
  private meta: VaultMeta | undefined;
  private records = new Map<string, EncryptedRecord>();

  getMeta(): Promise<VaultMeta | undefined> {
    return Promise.resolve(this.meta === undefined ? undefined : structuredClone(this.meta));
  }

  initMeta(meta: VaultMeta): Promise<void> {
    if (this.meta !== undefined) return Promise.reject(new VaultExistsError());
    try {
      this.meta = structuredClone(meta);
      return Promise.resolve();
    } catch (error) {
      return reject(error);
    }
  }

  countRecords(): Promise<number> {
    return Promise.resolve(this.records.size);
  }

  get(store: string, id: string): Promise<EncryptedRecord | undefined> {
    const record = this.records.get(keyOf(store, id));
    return Promise.resolve(record === undefined ? undefined : structuredClone(record));
  }

  getAll(store: string): Promise<EncryptedRecord[]> {
    const found = [...this.records.values()]
      .filter((record) => record.store === store)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return Promise.resolve(found.map((record) => structuredClone(record)));
  }

  getAllRecords(): Promise<EncryptedRecord[]> {
    return Promise.resolve(this.dump());
  }

  put(record: EncryptedRecord): Promise<void> {
    return this.transaction([{ type: 'put', record }]);
  }

  delete(store: string, id: string): Promise<void> {
    return this.transaction([{ type: 'delete', store, id }]);
  }

  transaction(ops: readonly WriteOp[]): Promise<void> {
    try {
      const next = new Map(this.records);
      for (const op of ops) {
        if (op.type === 'put') {
          next.set(keyOf(op.record.store, op.record.id), structuredClone(op.record));
        } else {
          next.delete(keyOf(op.store, op.id));
        }
      }
      this.records = next;
      return Promise.resolve();
    } catch (error) {
      return reject(error);
    }
  }

  replaceVault(meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void> {
    try {
      const nextMeta = structuredClone(meta);
      const next = new Map<string, EncryptedRecord>();
      for (const record of records) {
        next.set(keyOf(record.store, record.id), structuredClone(record));
      }
      this.meta = nextMeta;
      this.records = next;
      return Promise.resolve();
    } catch (error) {
      return reject(error);
    }
  }

  swapVault(expected: VaultMeta, meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void> {
    if (!sameMeta(this.meta, expected)) return Promise.reject(new VaultChangedError());
    return this.replaceVault(meta, records);
  }

  updateMeta(expected: VaultMeta, next: VaultMeta): Promise<void> {
    if (!sameMeta(this.meta, expected)) return Promise.reject(new VaultChangedError());
    try {
      this.meta = structuredClone(next);
      return Promise.resolve();
    } catch (error) {
      return reject(error);
    }
  }

  close(): void {
    // Nada que cerrar: los datos viven en este objeto.
  }

  /** Copia de todos los registros, tal cual están (lo que se va a escribir al restaurar). */
  dump(): EncryptedRecord[] {
    return [...this.records.values()].map((record) => structuredClone(record));
  }
}
