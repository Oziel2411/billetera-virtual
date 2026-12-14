// R2c (docs/PLAN-R2cd.md §5, tests 2, 3 y 6): bóveda v2, migración desde v1 y cambio de frase.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import {
  KDF_HASH,
  KDF_ITERATIONS,
  WeakPassphraseError,
  aadFor,
  createVerifier,
  decrypt,
  deriveKey,
  encrypt,
  generateSalt,
} from '../crypto';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, parseLocalDate } from '../domain';
import type { TransactionInput } from '../domain';
import { DexieAdapter, VaultChangedError, newId } from '../storage';
import type { EncryptedRecord, StorageAdapter, VaultMeta, VaultMetaV1 } from '../storage';
import { sealBackup, stageBackup } from './backup';
import { CorruptDataError, InvalidVaultError, WrongPassphraseError } from './errors';
import { changePassphrase, createVault, unlockVault } from './vault';
import { VaultStore } from './vault-store';

const PASSPHRASE = 'una frase larga para las pruebas';
const NEW_PASSPHRASE = 'la frase nueva también es larga';
const ALLOWED = { standalone: true, allowBrowser: false } as const;

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function dbName(): string {
  return `migration-test-${String(Date.now())}-${String(counter++)}`;
}
function track<T extends DexieAdapter>(adapter: T, name: string): T {
  opened.push({ adapter, name });
  return adapter;
}

afterEach(async () => {
  for (const { adapter, name } of opened.splice(0)) {
    adapter.close();
    await Dexie.delete(name);
  }
});

const baseInput: TransactionInput = {
  date: '2026-11-30',
  amountMinor: 123456,
  currency: 'ARS',
  categoryId: DEFAULT_CATEGORIES[0]?.id ?? '',
  source: { kind: 'account', accountId: DEFAULT_ACCOUNTS[0]?.id ?? '' },
  note: 'Supermercado Día',
};

/** Todo lo guardado, ordenado, para comparar byte a byte. */
async function rawState(adapter: StorageAdapter): Promise<{ meta: VaultMeta | undefined; records: EncryptedRecord[] }> {
  const records = (await adapter.getAllRecords()).sort((a, b) =>
    a.store === b.store ? (a.id < b.id ? -1 : 1) : a.store < b.store ? -1 : 1,
  );
  return { meta: await adapter.getMeta(), records };
}

const UNKNOWN_ID = newId();

/**
 * Una bóveda v1 como la de hoy: se arma una v2 con datos reales y se baja a v1 (clave de la frase
 * y AAD v1), más un registro de una colección que la app no conoce.
 */
async function v1Vault(adapter: DexieAdapter): Promise<{ meta: VaultMetaV1; keyV1: CryptoKey }> {
  const dek = await createVault(adapter, PASSPHRASE, ALLOWED);
  const store = new VaultStore(adapter, dek);
  await store.load();
  const card = await store.createCard({ name: 'Visa', closingDay: 10, dueDay: 20 });
  await store.createTransaction(baseInput);
  await store.createTransaction({ ...baseInput, source: { kind: 'card', cardId: card.id, installments: 3 } });

  const salt = generateSalt();
  const keyV1 = await deriveKey(PASSPHRASE, salt, KDF_ITERATIONS);
  const records: EncryptedRecord[] = [];
  for (const record of await adapter.getAllRecords()) {
    const value = await decrypt(dek, record, aadFor(record.store, record.id, 2));
    records.push({ store: record.store, id: record.id, ...(await encrypt(keyV1, value, aadFor(record.store, record.id, 1))) });
  }
  records.push({
    store: 'rara',
    id: UNKNOWN_ID,
    ...(await encrypt(keyV1, { id: UNKNOWN_ID, algo: 'de una versión futura' }, aadFor('rara', UNKNOWN_ID, 1))),
  });
  const meta: VaultMetaV1 = {
    id: 'vault',
    salt,
    kdf: { name: 'PBKDF2', hash: KDF_HASH, iterations: KDF_ITERATIONS },
    cryptoVersion: 1,
    verifier: await createVerifier(keyV1, 1),
  };
  await adapter.replaceVault(meta, records);
  return { meta, keyV1 };
}

describe('bóveda v2', () => {
  it('crear, bloquear y desbloquear con la frase: la DEK no es extraíble', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    await createVault(adapter, PASSPHRASE, ALLOWED);
    const meta = await adapter.getMeta();
    expect(meta?.cryptoVersion).toBe(2);
    const key = await unlockVault(adapter, PASSPHRASE);
    expect(key.extractable).toBe(false);
    await expect(unlockVault(adapter, NEW_PASSPHRASE)).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('un verificador adulterado (la DEK desenvuelve) da InvalidVaultError', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    await createVault(adapter, PASSPHRASE, ALLOWED);
    const meta = await adapter.getMeta();
    if (meta?.cryptoVersion !== 2) throw new Error('falta la meta v2');
    const ciphertext = new Uint8Array(meta.verifier.ciphertext);
    ciphertext[0] = (ciphertext[0] ?? 0) ^ 1;
    await adapter.updateMeta(meta, { ...meta, verifier: { iv: meta.verifier.iv, ciphertext } });
    await expect(unlockVault(adapter, PASSPHRASE)).rejects.toBeInstanceOf(InvalidVaultError);
  });
});

describe('migración v1 → v2', () => {
  it('migra todo (incluida una colección desconocida) y la clave vieja ya no abre nada', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    const { keyV1 } = await v1Vault(adapter);
    const countBefore = await adapter.countRecords();

    let migrating = 0;
    const key = await unlockVault(adapter, PASSPHRASE, {
      onMigrating: () => {
        migrating += 1;
      },
    });
    expect(migrating).toBe(1);
    expect((await adapter.getMeta())?.cryptoVersion).toBe(2);
    expect(await adapter.countRecords()).toBe(countBefore);

    const store = new VaultStore(adapter, key);
    await store.load();
    expect(store.getSnapshot().transactions).toHaveLength(2);
    expect(store.getSnapshot().cards.map((c) => c.name)).toStrictEqual(['Visa']);

    const unknown = await adapter.get('rara', UNKNOWN_ID);
    if (unknown === undefined) throw new Error('se perdió la colección desconocida');
    expect(await decrypt(key, unknown, aadFor('rara', UNKNOWN_ID, 2))).toStrictEqual({
      id: UNKNOWN_ID,
      algo: 'de una versión futura',
    });
    await expect(decrypt(keyV1, unknown, aadFor('rara', UNKNOWN_ID, 1))).rejects.toThrow();

    // El segundo desbloqueo ya no migra.
    await unlockVault(adapter, PASSPHRASE, {
      onMigrating: () => {
        migrating += 1;
      },
    });
    expect(migrating).toBe(1);
  });

  it('con la frase incorrecta no migra ni avisa', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    await v1Vault(adapter);
    const before = await rawState(adapter);
    let migrating = false;
    await expect(
      unlockVault(adapter, NEW_PASSPHRASE, {
        onMigrating: () => {
          migrating = true;
        },
      }),
    ).rejects.toBeInstanceOf(WrongPassphraseError);
    expect(migrating).toBe(false);
    expect(await rawState(adapter)).toStrictEqual(before);
  });

  it('falla cerrada: con un registro dañado da CorruptDataError y todo queda byte a byte igual', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    await v1Vault(adapter);
    const [victim] = await adapter.getAll('transactions');
    if (victim === undefined) throw new Error('falta un movimiento');
    const ciphertext = new Uint8Array(victim.ciphertext);
    ciphertext[0] = (ciphertext[0] ?? 0) ^ 1;
    await adapter.put({ ...victim, ciphertext });
    const before = await rawState(adapter);
    await expect(unlockVault(adapter, PASSPHRASE)).rejects.toBeInstanceOf(CorruptDataError);
    expect(await rawState(adapter)).toStrictEqual(before);
  });

  it('corte a mitad de camino: si la escritura falla, todo queda igual y el reintento funciona', async () => {
    class CutAdapter extends DexieAdapter {
      cut = true;
      override swapVault(expected: VaultMeta, meta: VaultMeta, records: readonly EncryptedRecord[]): Promise<void> {
        if (this.cut) return Promise.reject(new Error('corte simulado'));
        return super.swapVault(expected, meta, records);
      }
    }
    const name = dbName();
    const adapter = track(new CutAdapter(name), name);
    await v1Vault(adapter);
    const before = await rawState(adapter);
    await expect(unlockVault(adapter, PASSPHRASE)).rejects.toThrow('corte simulado');
    expect(await rawState(adapter)).toStrictEqual(before);
    adapter.cut = false;
    await unlockVault(adapter, PASSPHRASE);
    expect((await adapter.getMeta())?.cryptoVersion).toBe(2);
  });

  it('otra pestaña cambió la meta en el medio: VaultChangedError y nada escrito', async () => {
    class RacingAdapter extends DexieAdapter {
      armed = false;
      racedMeta: VaultMetaV1 | null = null;
      override async getAllRecords(): Promise<EncryptedRecord[]> {
        const records = await super.getAllRecords();
        const meta = await this.getMeta();
        if (this.armed && meta?.cryptoVersion === 1) {
          this.armed = false;
          this.racedMeta = { ...meta, salt: generateSalt() };
          await this.updateMeta(meta, this.racedMeta);
        }
        return records;
      }
    }
    const name = dbName();
    const adapter = track(new RacingAdapter(name), name);
    await v1Vault(adapter);
    const recordsBefore = (await rawState(adapter)).records;
    adapter.armed = true;
    await expect(unlockVault(adapter, PASSPHRASE)).rejects.toBeInstanceOf(VaultChangedError);
    expect(await rawState(adapter)).toStrictEqual({ meta: adapter.racedMeta, records: recordsBefore });
  });
});

describe('cambiar la frase', () => {
  it('la vieja deja de abrir y la nueva abre los mismos datos; conserva el verificador y Face ID', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    const dek = await createVault(adapter, PASSPHRASE, ALLOWED);
    const store = new VaultStore(adapter, dek);
    await store.load();
    await store.createTransaction(baseInput);
    const meta = await adapter.getMeta();
    if (meta?.cryptoVersion !== 2) throw new Error('falta la meta v2');
    const faceId = {
      credentialId: new Uint8Array([1, 2, 3]),
      prfSalt: new Uint8Array(32).fill(4),
      wrappedDek: { iv: new Uint8Array(12).fill(5), ciphertext: new Uint8Array(48).fill(6) },
    };
    await adapter.updateMeta(meta, { ...meta, faceId });
    const recordsBefore = (await rawState(adapter)).records;

    await changePassphrase(adapter, PASSPHRASE, NEW_PASSPHRASE);

    const after = await adapter.getMeta();
    if (after?.cryptoVersion !== 2) throw new Error('falta la meta v2');
    expect(after.faceId).toStrictEqual(faceId);
    expect(after.verifier).toStrictEqual(meta.verifier);
    expect(after.salt).not.toStrictEqual(meta.salt);
    expect((await rawState(adapter)).records).toStrictEqual(recordsBefore);
    await expect(unlockVault(adapter, PASSPHRASE)).rejects.toBeInstanceOf(WrongPassphraseError);
    const key = await unlockVault(adapter, NEW_PASSPHRASE);
    const reopened = new VaultStore(adapter, key);
    await reopened.load();
    expect(reopened.getSnapshot().transactions).toHaveLength(1);
  });

  it('con la frase actual incorrecta, o una nueva corta, no cambia nada', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    await createVault(adapter, PASSPHRASE, ALLOWED);
    const before = await rawState(adapter);
    await expect(changePassphrase(adapter, NEW_PASSPHRASE, 'otra frase más larga')).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
    await expect(changePassphrase(adapter, PASSPHRASE, 'corta')).rejects.toBeInstanceOf(WeakPassphraseError);
    expect(await rawState(adapter)).toStrictEqual(before);
  });

  it('un backup hecho antes se abre con la frase vieja, no con la nueva', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    const dek = await createVault(adapter, PASSPHRASE, ALLOWED);
    const store = new VaultStore(adapter, dek);
    await store.load();
    await store.createTransaction(baseInput);
    const meta = await adapter.getMeta();
    if (meta?.cryptoVersion !== 2) throw new Error('falta la meta v2');
    const file = await sealBackup(await store.exportData(), dek, meta, parseLocalDate('2026-12-14'));

    await changePassphrase(adapter, PASSPHRASE, NEW_PASSPHRASE);

    await expect(stageBackup(file, NEW_PASSPHRASE)).rejects.toBeInstanceOf(WrongPassphraseError);
    const staged = await stageBackup(file, PASSPHRASE);
    expect(staged.summary.counts.transactions).toBe(1);
    expect(staged.meta.salt).toStrictEqual(meta.salt);
  });

  it('clearBackupMark deja el aviso de backup vencido', async () => {
    const name = dbName();
    const adapter = track(new DexieAdapter(name), name);
    const dek = await createVault(adapter, PASSPHRASE, ALLOWED);
    const store = new VaultStore(adapter, dek);
    await store.load();
    await store.markBackupOn(parseLocalDate('2026-12-10'));
    expect(store.getSnapshot().lastBackupOn).toBe('2026-12-10');
    await store.clearBackupMark();
    expect(store.getSnapshot().lastBackupOn).toBeNull();
    const reopened = new VaultStore(adapter, dek);
    await reopened.load();
    expect(reopened.getSnapshot().lastBackupOn).toBeNull();
    expect((await reopened.exportData()).settings).not.toHaveProperty('lastBackupOn');
  });
});
