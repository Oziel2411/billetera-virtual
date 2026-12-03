import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, aadFor, deriveKey, encrypt, generateSalt, utf8Encode } from '../crypto';
import type { Bytes } from '../crypto';
import { DexieAdapter, EncryptedRepo, IntegrityError, isUuid, newId } from './index';
import type { WriteOp } from './index';

interface Gasto {
  id: string;
  nota: string;
  monto: number;
}

function parseGasto(value: unknown): Gasto {
  if (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'nota' in value &&
    typeof value.nota === 'string' &&
    'monto' in value &&
    typeof value.monto === 'number'
  ) {
    return { id: value.id, nota: value.nota, monto: value.monto };
  }
  throw new TypeError('Gasto inválido');
}

let key: CryptoKey;
beforeAll(async () => {
  key = await deriveKey('una frase larga para las pruebas', generateSalt(), KDF_ITERATIONS);
});

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function freshAdapter(): { adapter: DexieAdapter; name: string } {
  const name = `test-${String(Date.now())}-${String(counter++)}`;
  const entry = { adapter: new DexieAdapter(name), name };
  opened.push(entry);
  return entry;
}

afterEach(async () => {
  for (const { adapter, name } of opened.splice(0)) {
    adapter.close();
    await Dexie.delete(name);
  }
});

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

describe('EncryptedRepo', () => {
  it('put / get / getAll / delete', async () => {
    const { adapter } = freshAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    const a: Gasto = { id: newId(), nota: 'Supermercado Día', monto: 4815162342 };
    const b: Gasto = { id: newId(), nota: 'Café ☕', monto: 1500 };
    await repo.put(a);
    await repo.put(b);
    expect(await repo.get(a.id)).toStrictEqual(a);
    expect((await repo.getAll()).sort((x, y) => x.id.localeCompare(y.id))).toStrictEqual(
      [a, b].sort((x, y) => x.id.localeCompare(y.id)),
    );
    await repo.delete(a.id);
    expect(await repo.get(a.id)).toBeUndefined();
    expect(await repo.getAll()).toStrictEqual([b]);
  });

  it('en disco solo hay {store, id, iv, ciphertext} y nada en claro', async () => {
    const { adapter, name } = freshAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    const gasto: Gasto = { id: newId(), nota: 'Supermercado Día', monto: 4815162342 };
    await repo.put(gasto);

    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      expect(rows).toHaveLength(1);
      for (const row of rows) {
        expect(Object.keys(row).sort()).toStrictEqual(['ciphertext', 'id', 'iv', 'store']);
        const json = JSON.stringify(row);
        expect(json).not.toContain('Supermercado');
        expect(json).not.toContain('4815162342');
        const ciphertext = row['ciphertext'];
        expect(ciphertext).toBeInstanceOf(Uint8Array);
        if (ciphertext instanceof Uint8Array) {
          expect(contains(ciphertext, utf8Encode('Supermercado Día'))).toBe(false);
          expect(contains(ciphertext, utf8Encode('4815162342'))).toBe(false);
        }
      }
    } finally {
      raw.close();
    }
  });

  it('rechaza ids que no son UUID y colecciones con nombre inválido', async () => {
    const { adapter } = freshAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    await expect(repo.put({ id: 'no-es-uuid', nota: 'x', monto: 1 })).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(() => new EncryptedRepo(adapter, key, 'Mala-Coleccion', parseGasto)).toThrow(TypeError);
    expect(isUuid(newId())).toBe(true);
  });

  it('un ciphertext copiado a otro id no se puede leer (AAD)', async () => {
    const { adapter } = freshAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    const gasto: Gasto = { id: newId(), nota: 'x', monto: 1 };
    await repo.put(gasto);
    const original = await adapter.get('gastos', gasto.id);
    if (original === undefined) throw new Error('falta el registro');
    const otherId = newId();
    await adapter.put({ ...original, id: otherId });
    await expect(repo.get(otherId)).rejects.toMatchObject({ name: 'DecryptionError' });
  });

  it('IntegrityError si el id descifrado no coincide con el id en disco', async () => {
    const { adapter } = freshAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    const gasto: Gasto = { id: newId(), nota: 'x', monto: 1 };
    // Cifrado legítimo para otro id, guardado bajo ese otro id: el AAD coincide pero el contenido no.
    const otherId = newId();
    const payload = await encrypt(key, gasto, aadFor('gastos', otherId));
    await adapter.put({ store: 'gastos', id: otherId, ...payload });
    await expect(repo.get(otherId)).rejects.toBeInstanceOf(IntegrityError);
  });
});

describe('transaction', () => {
  it('es atómica: si IndexedDB rechaza una operación, no queda ninguna', async () => {
    const { adapter } = freshAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    const valid: Gasto = { id: newId(), nota: 'válido', monto: 1 };
    const validOp = await repo.preparePut(valid);

    // La falla ocurre dentro de IndexedDB: una función no es clonable (DataCloneError).
    // El cast doble es inevitable para forzar un valor que el tipo prohíbe.
    const notCloneable = (() => 0) as unknown as Bytes;
    const badOp: WriteOp = {
      type: 'put',
      record: { store: 'gastos', id: newId(), iv: new Uint8Array(12), ciphertext: notCloneable },
    };

    await expect(adapter.transaction([validOp, badOp])).rejects.toMatchObject({
      name: 'DataCloneError',
    });
    expect(await adapter.get('gastos', valid.id)).toBeUndefined();
    expect(await adapter.countRecords()).toBe(0);

    // Control: el mismo put válido, solo, sí se persiste.
    await adapter.transaction([validOp]);
    expect(await repo.get(valid.id)).toStrictEqual(valid);
  });

  it('aplica puts y deletes juntos', async () => {
    const { adapter } = freshAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    const a: Gasto = { id: newId(), nota: 'a', monto: 1 };
    const b: Gasto = { id: newId(), nota: 'b', monto: 2 };
    await repo.put(a);
    await adapter.transaction([await repo.preparePut(b), repo.prepareDelete(a.id)]);
    expect(await repo.getAll()).toStrictEqual([b]);
  });
});
