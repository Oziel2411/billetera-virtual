import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import {
  KDF_HASH,
  KDF_ITERATIONS,
  WeakPassphraseError,
  createVerifier,
  deriveKey,
  encrypt,
  aadFor,
  generateSalt,
} from '../crypto';
import { DexieAdapter, VaultExistsError } from '../storage';
import type { VaultMeta } from '../storage';
import { InstallGuardError, InvalidVaultError, NoVaultError, WrongPassphraseError } from './errors';
import { canCreateVault } from './install-guard';
import { createVault, unlockVault } from './vault';

const PASSPHRASE = 'una frase larga para las pruebas';
const ALLOWED = { standalone: true, allowBrowser: false } as const;

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function freshAdapter(): DexieAdapter {
  const name = `vault-test-${String(Date.now())}-${String(counter++)}`;
  const adapter = new DexieAdapter(name);
  opened.push({ adapter, name });
  return adapter;
}

afterEach(async () => {
  for (const { adapter, name } of opened.splice(0)) {
    adapter.close();
    await Dexie.delete(name);
  }
});

describe('guardia de instalación', () => {
  it('canCreateVault', () => {
    expect(canCreateVault({ standalone: false, allowBrowser: false })).toBe(false);
    expect(canCreateVault({ standalone: true, allowBrowser: false })).toBe(true);
    expect(canCreateVault({ standalone: false, allowBrowser: true })).toBe(true);
  });

  it('createVault sin standalone ni allowBrowser falla y no crea nada', async () => {
    const adapter = freshAdapter();
    await expect(
      createVault(adapter, PASSPHRASE, { standalone: false, allowBrowser: false }),
    ).rejects.toBeInstanceOf(InstallGuardError);
    expect(await adapter.getMeta()).toBeUndefined();
  });

  it('con allowBrowser: true funciona', async () => {
    const adapter = freshAdapter();
    const key = await createVault(adapter, PASSPHRASE, { standalone: false, allowBrowser: true });
    expect(key.extractable).toBe(false);
    expect(await adapter.getMeta()).toBeDefined();
  });
});

describe('createVault / unlockVault', () => {
  it('crea con standalone y desbloquea con la misma frase', async () => {
    const adapter = freshAdapter();
    await createVault(adapter, PASSPHRASE, ALLOWED);
    const key = await unlockVault(adapter, PASSPHRASE);
    expect(key.extractable).toBe(false);
  });

  it('frase incorrecta → WrongPassphraseError', async () => {
    const adapter = freshAdapter();
    await createVault(adapter, PASSPHRASE, ALLOWED);
    await expect(unlockVault(adapter, 'otra frase totalmente distinta')).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
  });

  it('sin bóveda → NoVaultError', async () => {
    await expect(unlockVault(freshAdapter(), PASSPHRASE)).rejects.toBeInstanceOf(NoVaultError);
  });

  it('frase de 11 code points (con emoji de 2 unidades UTF-16) → WeakPassphraseError', async () => {
    const adapter = freshAdapter();
    const phrase = `${'a'.repeat(10)}🧉`;
    expect(phrase.length).toBe(12);
    expect(Array.from(phrase)).toHaveLength(11);
    await expect(createVault(adapter, phrase, ALLOWED)).rejects.toBeInstanceOf(WeakPassphraseError);
    expect(await adapter.getMeta()).toBeUndefined();
  });

  it('dos createVault → VaultExistsError y la meta original queda intacta', async () => {
    const adapter = freshAdapter();
    await createVault(adapter, PASSPHRASE, ALLOWED);
    const before = await adapter.getMeta();
    await expect(createVault(adapter, 'frase nueva bien larga', ALLOWED)).rejects.toBeInstanceOf(
      VaultExistsError,
    );
    expect(await adapter.getMeta()).toStrictEqual(before);
    await expect(unlockVault(adapter, PASSPHRASE)).resolves.toBeDefined();
  });

  it('initMeta nunca pisa una meta existente', async () => {
    const adapter = freshAdapter();
    await createVault(adapter, PASSPHRASE, ALLOWED);
    const meta = await adapter.getMeta();
    if (meta === undefined) throw new Error('falta la meta');
    await expect(adapter.initMeta({ ...meta, salt: generateSalt() })).rejects.toBeInstanceOf(
      VaultExistsError,
    );
    expect(await adapter.getMeta()).toStrictEqual(meta);
  });

  it('no crea bóveda si hay registros huérfanos', async () => {
    const adapter = freshAdapter();
    await adapter.put({
      store: 'gastos',
      id: '11111111-1111-4111-8111-111111111111',
      iv: new Uint8Array(12),
      ciphertext: new Uint8Array(16),
    });
    await expect(createVault(adapter, PASSPHRASE, ALLOWED)).rejects.toBeInstanceOf(
      VaultExistsError,
    );
    expect(await adapter.getMeta()).toBeUndefined();
  });

  it('meta adulterada con iterations: 1000 → unlockVault la rechaza', async () => {
    const adapter = freshAdapter();
    const salt = generateSalt();
    const key = await deriveKey(PASSPHRASE, salt, KDF_ITERATIONS);
    const tampered: VaultMeta = {
      id: 'vault',
      salt,
      kdf: { name: 'PBKDF2', hash: KDF_HASH, iterations: 1000 },
      cryptoVersion: 1,
      verifier: await createVerifier(key),
    };
    await adapter.initMeta(tampered);
    await expect(unlockVault(adapter, PASSPHRASE)).rejects.toBeInstanceOf(InvalidVaultError);
  });

  it('verificador con contenido distinto (clave correcta) lanza en vez de decir "frase incorrecta"', async () => {
    const adapter = freshAdapter();
    const salt = generateSalt();
    const key = await deriveKey(PASSPHRASE, salt, KDF_ITERATIONS);
    await adapter.initMeta({
      id: 'vault',
      salt,
      kdf: { name: 'PBKDF2', hash: KDF_HASH, iterations: KDF_ITERATIONS },
      cryptoVersion: 1,
      verifier: await encrypt(key, { kind: 'otra-cosa' }, aadFor('meta', 'verifier', 1)),
    });
    await expect(unlockVault(adapter, PASSPHRASE)).rejects.toMatchObject({
      name: 'DecryptionError',
    });
  });
});
