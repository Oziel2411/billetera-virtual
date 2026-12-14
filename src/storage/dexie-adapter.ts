import Dexie from 'dexie';
import type { Table } from 'dexie';
import { VaultChangedError, VaultExistsError } from './errors';
import { sameMeta } from './meta-equal';
import type { EncryptedRecord, StorageAdapter, VaultMeta, WriteOp } from './types';

class VaultDb extends Dexie {
  declare meta: Table<VaultMeta, string>;
  declare records: Table<EncryptedRecord, [string, string]>;

  constructor(name: string) {
    super(name);
    // Una sola tabla `records`: agregar colecciones no requiere migrar el schema.
    this.version(1).stores({ meta: 'id', records: '[store+id], store' });
  }
}

export class DexieAdapter implements StorageAdapter {
  private readonly db: VaultDb;

  constructor(dbName = 'billetera') {
    this.db = new VaultDb(dbName);
  }

  getMeta(): Promise<VaultMeta | undefined> {
    return this.db.meta.get('vault');
  }

  async initMeta(meta: VaultMeta): Promise<void> {
    try {
      await this.db.meta.add(meta);
    } catch (error) {
      if (error instanceof Error && error.name === 'ConstraintError') {
        throw new VaultExistsError();
      }
      throw error;
    }
  }

  countRecords(): Promise<number> {
    return this.db.records.count();
  }

  get(store: string, id: string): Promise<EncryptedRecord | undefined> {
    return this.db.records.get([store, id]);
  }

  getAll(store: string): Promise<EncryptedRecord[]> {
    return this.db.records.where('store').equals(store).toArray();
  }

  getAllRecords(): Promise<EncryptedRecord[]> {
    return this.db.records.toArray();
  }

  put(record: EncryptedRecord): Promise<void> {
    return this.transaction([{ type: 'put', record }]);
  }

  delete(store: string, id: string): Promise<void> {
    return this.transaction([{ type: 'delete', store, id }]);
  }

  /** Dentro solo se esperan operaciones de Dexie: nada de Web Crypto. */
  transaction(ops: readonly WriteOp[]): Promise<void> {
    return this.db.transaction('rw', this.db.records, async () => {
      for (const op of ops) {
        if (op.type === 'put') {
          await this.db.records.put(op.record);
        } else {
          await this.db.records.delete([op.store, op.id]);
        }
      }
    });
  }

  /** Una sola transacción sobre `meta` y `records`: si algo falla, aborta y no cambia nada. */
  replaceVault(meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void> {
    return this.db.transaction('rw', this.db.meta, this.db.records, async () => {
      await this.db.records.clear();
      await this.db.meta.put(meta);
      await this.db.records.bulkPut([...records]);
    });
  }

  /** Lee y compara la meta dentro de la misma transacción: nadie escribe en el medio. */
  swapVault(expected: VaultMeta, meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void> {
    return this.db.transaction('rw', this.db.meta, this.db.records, async () => {
      if (!sameMeta(await this.db.meta.get('vault'), expected)) throw new VaultChangedError();
      await this.db.records.clear();
      await this.db.meta.put(meta);
      await this.db.records.bulkPut([...records]);
    });
  }

  updateMeta(expected: VaultMeta, next: VaultMeta): Promise<void> {
    return this.db.transaction('rw', this.db.meta, async () => {
      if (!sameMeta(await this.db.meta.get('vault'), expected)) throw new VaultChangedError();
      await this.db.meta.put(next);
    });
  }

  close(): void {
    this.db.close();
  }
}
