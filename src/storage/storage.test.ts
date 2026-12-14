import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, aadFor, deriveKey, encrypt, generateSalt, utf8Encode } from '../crypto';
import type { Bytes } from '../crypto';
import {
  DexieAdapter,
  EncryptedRepo,
  IntegrityError,
  MemoryAdapter,
  VaultChangedError,
  VaultExistsError,
  isUuid,
  newId,
  sameMeta,
} from './index';
import type { EncryptedRecord, StorageAdapter, VaultMeta, WriteOp } from './index';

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

type AdapterFactory = () => StorageAdapter;
const ADAPTERS: readonly [string, AdapterFactory][] = [
  ['DexieAdapter', () => freshAdapter().adapter],
  ['MemoryAdapter', () => new MemoryAdapter()],
];

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

describe.each(ADAPTERS)('EncryptedRepo sobre %s', (_name, makeAdapter) => {
  it('put / get / getAll / delete', async () => {
    const adapter = makeAdapter();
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

  it('rechaza ids que no son UUID y colecciones con nombre inválido', async () => {
    const adapter = makeAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    await expect(repo.put({ id: 'no-es-uuid', nota: 'x', monto: 1 })).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(() => new EncryptedRepo(adapter, key, 'Mala-Coleccion', parseGasto)).toThrow(TypeError);
    expect(isUuid(newId())).toBe(true);
  });

  it('un ciphertext copiado a otro id no se puede leer (AAD)', async () => {
    const adapter = makeAdapter();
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
    const adapter = makeAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    const gasto: Gasto = { id: newId(), nota: 'x', monto: 1 };
    // Cifrado legítimo para otro id, guardado bajo ese otro id: el AAD coincide pero el contenido no.
    const otherId = newId();
    const payload = await encrypt(key, gasto, aadFor('gastos', otherId));
    await adapter.put({ store: 'gastos', id: otherId, ...payload });
    await expect(repo.get(otherId)).rejects.toBeInstanceOf(IntegrityError);
  });
});

describe('DexieAdapter en disco', () => {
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

});

describe.each(ADAPTERS)('transaction sobre %s', (_name, makeAdapter) => {
  it('es atómica: si el almacenamiento rechaza una operación, no queda ninguna', async () => {
    const adapter = makeAdapter();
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
    const adapter = makeAdapter();
    const repo = new EncryptedRepo(adapter, key, 'gastos', parseGasto);
    const a: Gasto = { id: newId(), nota: 'a', monto: 1 };
    const b: Gasto = { id: newId(), nota: 'b', monto: 2 };
    await repo.put(a);
    await adapter.transaction([await repo.preparePut(b), repo.prepareDelete(a.id)]);
    expect(await repo.getAll()).toStrictEqual([b]);
  });
});

function fakeMeta(seed: number): VaultMeta {
  return {
    id: 'vault',
    salt: new Uint8Array(16).fill(seed),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF_ITERATIONS },
    cryptoVersion: 1,
    verifier: { iv: new Uint8Array(12).fill(seed), ciphertext: new Uint8Array(40).fill(seed) },
  };
}

function fakeRecord(store: string, seed: number): EncryptedRecord {
  return {
    store,
    id: newId(),
    iv: new Uint8Array(12).fill(seed),
    ciphertext: new Uint8Array(32).fill(seed),
  };
}

const byKey = (a: EncryptedRecord, b: EncryptedRecord): number =>
  a.store === b.store ? (a.id < b.id ? -1 : 1) : a.store < b.store ? -1 : 1;

/** Estado completo del adapter, para comparar antes y después. */
async function stateOf(adapter: StorageAdapter): Promise<{ meta: VaultMeta | undefined; records: EncryptedRecord[]; count: number }> {
  const records = [...(await adapter.getAll('gastos')), ...(await adapter.getAll('otros'))].sort(byKey);
  return { meta: await adapter.getMeta(), records, count: await adapter.countRecords() };
}

describe.each(ADAPTERS)('meta y replaceVault sobre %s', (_name, makeAdapter) => {
  it('initMeta no pisa: la segunda da VaultExistsError y la meta sigue igual', async () => {
    const adapter = makeAdapter();
    expect(await adapter.getMeta()).toBeUndefined();
    await adapter.initMeta(fakeMeta(1));
    await expect(adapter.initMeta(fakeMeta(2))).rejects.toBeInstanceOf(VaultExistsError);
    expect(await adapter.getMeta()).toStrictEqual(fakeMeta(1));
  });

  it('replaceVault reemplaza la meta y todos los registros', async () => {
    const adapter = makeAdapter();
    await adapter.initMeta(fakeMeta(1));
    const old = [fakeRecord('gastos', 1), fakeRecord('gastos', 2), fakeRecord('otros', 3)];
    await adapter.transaction(old.map((record): WriteOp => ({ type: 'put', record })));

    const fresh = [fakeRecord('gastos', 7), fakeRecord('otros', 8)];
    await adapter.replaceVault(fakeMeta(9), fresh);

    expect(await adapter.getMeta()).toStrictEqual(fakeMeta(9));
    expect(await adapter.countRecords()).toBe(2);
    for (const record of old) expect(await adapter.get(record.store, record.id)).toBeUndefined();
    expect((await stateOf(adapter)).records).toStrictEqual([...fresh].sort(byKey));
  });

  it('replaceVault sobre un dispositivo vacío', async () => {
    const adapter = makeAdapter();
    const fresh = [fakeRecord('gastos', 4)];
    await adapter.replaceVault(fakeMeta(5), fresh);
    expect(await stateOf(adapter)).toStrictEqual({ meta: fakeMeta(5), records: fresh, count: 1 });
  });

  it('es atómica: si el almacenamiento rechaza un registro adentro, nada cambia', async () => {
    const adapter = makeAdapter();
    await adapter.initMeta(fakeMeta(1));
    const old = [fakeRecord('gastos', 1), fakeRecord('gastos', 2), fakeRecord('otros', 3)];
    await adapter.transaction(old.map((record): WriteOp => ({ type: 'put', record })));
    const before = await stateOf(adapter);

    // La falla ocurre dentro del almacenamiento (DataCloneError), no en una validación previa.
    // El cast doble es inevitable para forzar un valor que el tipo prohíbe.
    const notCloneable = (() => 0) as unknown as Bytes;
    const batch = [
      fakeRecord('gastos', 7),
      fakeRecord('otros', 8),
      { store: 'gastos', id: newId(), iv: new Uint8Array(12), ciphertext: notCloneable },
    ];
    await expect(adapter.replaceVault(fakeMeta(9), batch)).rejects.toThrow();

    const after = await stateOf(adapter);
    expect(after).toStrictEqual(before);
    expect(after.meta).toStrictEqual(fakeMeta(1));
    expect(after.count).toBe(3);
  });
});

describe('DexieAdapter: replaceVault atómica, en crudo', () => {
  it('las tablas meta y records quedan idénticas byte a byte', async () => {
    const { adapter, name } = freshAdapter();
    await adapter.initMeta(fakeMeta(1));
    await adapter.transaction([fakeRecord('gastos', 1), fakeRecord('otros', 2)].map((record): WriteOp => ({ type: 'put', record })));

    const readRaw = async (): Promise<{ meta: unknown[]; records: unknown[] }> => {
      const raw = new Dexie(name);
      await raw.open();
      try {
        return {
          meta: await raw.table('meta').toArray(),
          records: await raw.table('records').toArray(),
        };
      } finally {
        raw.close();
      }
    };
    const before = await readRaw();
    const notCloneable = (() => 0) as unknown as Bytes;
    const bad: EncryptedRecord = { store: 'gastos', id: newId(), iv: new Uint8Array(12), ciphertext: notCloneable };
    const error = await adapter.replaceVault(fakeMeta(9), [fakeRecord('gastos', 3), bad]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(await readRaw()).toStrictEqual(before);
  });
});

describe('MemoryAdapter', () => {
  it('guarda y devuelve copias: mutar lo leído o lo escrito no cambia lo guardado', async () => {
    const adapter = new MemoryAdapter();
    const record = fakeRecord('gastos', 1);
    await adapter.put(record);
    record.ciphertext[0] = 99;
    const read = await adapter.get('gastos', record.id);
    expect(read?.ciphertext[0]).toBe(1);
    if (read !== undefined) read.ciphertext[1] = 77;
    expect((await adapter.get('gastos', record.id))?.ciphertext[1]).toBe(1);
    const meta = fakeMeta(2);
    await adapter.initMeta(meta);
    meta.salt[0] = 0;
    expect((await adapter.getMeta())?.salt[0]).toBe(2);
  });

  it('dump devuelve todos los registros, como copias', async () => {
    const adapter = new MemoryAdapter();
    const records = [fakeRecord('gastos', 1), fakeRecord('otros', 2)];
    await adapter.transaction(records.map((record): WriteOp => ({ type: 'put', record })));
    const dumped = adapter.dump().sort(byKey);
    expect(dumped).toStrictEqual([...records].sort(byKey));
    const first = dumped[0];
    if (first !== undefined) first.iv[0] = 50;
    expect(adapter.dump().every((record) => record.iv[0] !== 50)).toBe(true);
  });
});

describe.each(ADAPTERS)('R2c: getAllRecords, swapVault y updateMeta sobre %s', (_name, makeAdapter) => {
  it('getAllRecords trae los registros de todas las colecciones', async () => {
    const adapter = makeAdapter();
    const records = [fakeRecord('gastos', 1), fakeRecord('otros', 2), fakeRecord('rara', 3)];
    await adapter.transaction(records.map((record): WriteOp => ({ type: 'put', record })));
    expect((await adapter.getAllRecords()).sort(byKey)).toStrictEqual([...records].sort(byKey));
  });

  it('swapVault reemplaza todo si la meta es la esperada', async () => {
    const adapter = makeAdapter();
    await adapter.initMeta(fakeMeta(1));
    await adapter.transaction([{ type: 'put', record: fakeRecord('gastos', 1) }]);
    const fresh = [fakeRecord('gastos', 7)];
    await adapter.swapVault(fakeMeta(1), fakeMeta(9), fresh);
    expect(await stateOf(adapter)).toStrictEqual({ meta: fakeMeta(9), records: fresh, count: 1 });
  });

  it('swapVault con otra meta da VaultChangedError y no escribe nada', async () => {
    const adapter = makeAdapter();
    await adapter.initMeta(fakeMeta(1));
    await adapter.transaction([{ type: 'put', record: fakeRecord('gastos', 1) }]);
    const before = await stateOf(adapter);
    await expect(adapter.swapVault(fakeMeta(2), fakeMeta(9), [fakeRecord('gastos', 7)])).rejects.toBeInstanceOf(
      VaultChangedError,
    );
    expect(await stateOf(adapter)).toStrictEqual(before);
  });

  it('swapVault sin meta da VaultChangedError', async () => {
    const adapter = makeAdapter();
    await expect(adapter.swapVault(fakeMeta(1), fakeMeta(9), [])).rejects.toBeInstanceOf(VaultChangedError);
    expect(await adapter.getMeta()).toBeUndefined();
  });

  it('updateMeta cambia solo la meta, y solo si es la esperada', async () => {
    const adapter = makeAdapter();
    await adapter.initMeta(fakeMeta(1));
    await adapter.transaction([{ type: 'put', record: fakeRecord('gastos', 1) }]);
    const records = (await stateOf(adapter)).records;
    await expect(adapter.updateMeta(fakeMeta(2), fakeMeta(9))).rejects.toBeInstanceOf(VaultChangedError);
    expect(await adapter.getMeta()).toStrictEqual(fakeMeta(1));
    await adapter.updateMeta(fakeMeta(1), fakeMeta(9));
    expect(await stateOf(adapter)).toStrictEqual({ meta: fakeMeta(9), records, count: 1 });
  });
});

describe('sameMeta', () => {
  it('compara byte a byte y las claves opcionales', () => {
    expect(sameMeta(fakeMeta(1), fakeMeta(1))).toBe(true);
    expect(sameMeta(fakeMeta(1), fakeMeta(2))).toBe(false);
    expect(sameMeta(undefined, fakeMeta(1))).toBe(false);
    expect(sameMeta({ ...fakeMeta(1), extra: 1 } as unknown as VaultMeta, fakeMeta(1))).toBe(false);
  });
});
