import { aadFor, decrypt, encrypt } from '../crypto';
import type { EncryptedRecord, StorageAdapter, WriteOp } from './types';
import { IntegrityError } from './errors';
import { isUuid } from './ids';

const STORE_RE = /^[a-z][a-zA-Z0-9]*$/;

/**
 * Repositorio cifrado de una colección. Las entidades tienen que ser JSON puro
 * (fechas como string, dinero como enteros): `Date`, `Map` y `undefined` no sobreviven.
 * `parse` es un type guard escrito a mano por entidad; tiene que lanzar si el valor no es válido.
 */
export class EncryptedRepo<T extends { id: string }> {
  constructor(
    private readonly adapter: StorageAdapter,
    private readonly key: CryptoKey,
    private readonly store: string,
    private readonly parse: (value: unknown) => T,
  ) {
    if (!STORE_RE.test(store)) {
      throw new TypeError('Nombre de colección inválido.');
    }
  }

  async get(id: string): Promise<T | undefined> {
    const record = await this.adapter.get(this.store, id);
    return record === undefined ? undefined : this.open(record);
  }

  async getAll(): Promise<T[]> {
    const records = await this.adapter.getAll(this.store);
    return Promise.all(records.map((record) => this.open(record)));
  }

  /** Descifra registros ya leídos (por ejemplo, todos los de la bóveda en una sola lectura). */
  async openAll(records: readonly EncryptedRecord[]): Promise<T[]> {
    return Promise.all(records.map((record) => this.open(record)));
  }

  async put(entity: T): Promise<void> {
    const op = await this.preparePut(entity);
    await this.adapter.transaction([op]);
  }

  async delete(id: string): Promise<void> {
    await this.adapter.transaction([this.prepareDelete(id)]);
  }

  /** Cifra FUERA de la transacción; el resultado se pasa a `adapter.transaction`. */
  async preparePut(entity: T): Promise<WriteOp> {
    if (!isUuid(entity.id)) {
      throw new TypeError('El id de la entidad tiene que ser un UUID.');
    }
    const { iv, ciphertext } = await encrypt(this.key, entity, aadFor(this.store, entity.id));
    return { type: 'put', record: { store: this.store, id: entity.id, iv, ciphertext } };
  }

  prepareDelete(id: string): WriteOp {
    return { type: 'delete', store: this.store, id };
  }

  private async open(record: EncryptedRecord): Promise<T> {
    if (record.store !== this.store) {
      throw new IntegrityError();
    }
    const value = await decrypt(
      this.key,
      { iv: record.iv, ciphertext: record.ciphertext },
      aadFor(record.store, record.id),
    );
    const entity = this.parse(value);
    if (entity.id !== record.id) {
      throw new IntegrityError();
    }
    return entity;
  }
}
