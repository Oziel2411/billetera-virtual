// Una sola ventana desbloqueada a la vez (revisión de F11b). Con un LockManager falso: el de verdad no existe en Node.
import { beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import { DEFAULT_ACCOUNTS, SETTINGS_ID } from '../domain';
import { EncryptedRepo, MemoryAdapter } from '../storage';
import type { WriteOp } from '../storage';
import { VaultOpenedElsewhereError } from './errors';
import { VAULT_LOCK, WRITE_LOCK, acquireVaultLease } from './vault-lock';
import type { WriteGate } from './vault-lock';
import { VaultStore } from './vault-store';
import type { VaultSettings } from './vault-store';

let key: CryptoKey;
beforeAll(async () => {
  key = await deriveKey('una frase larga para las pruebas', generateSalt(), KDF_ITERATIONS);
});

type Callback = (lock: unknown) => Promise<unknown>;

/** Lo justo de Web Locks: exclusivo, `steal` y `signal`. Una espera por lock alcanza para estos tests. */
class FakeLocks {
  private readonly holders = new Map<string, { readonly reject: (error: unknown) => void; readonly done: Promise<void> }>();

  isHeld(name: string): boolean {
    return this.holders.has(name);
  }

  request(name: string, options: LockOptions, callback: Callback): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const start = async (): Promise<void> => {
        let finish: () => void = () => undefined;
        const done = new Promise<void>((resolveDone) => {
          finish = resolveDone;
        });
        this.holders.set(name, { reject, done });
        try {
          resolve(await callback({ name }));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        } finally {
          if (this.holders.get(name)?.done === done) this.holders.delete(name);
          finish();
        }
      };
      const current = this.holders.get(name);
      if (current === undefined) {
        void start();
        return;
      }
      if (options.steal === true) {
        this.holders.delete(name);
        current.reject(new DOMException('Robado', 'AbortError'));
        void start();
        return;
      }
      const state = { aborted: false };
      options.signal?.addEventListener('abort', () => {
        state.aborted = true;
        reject(new DOMException('Tope', 'AbortError'));
      });
      void current.done.then(() => {
        if (!state.aborted) void start();
      });
    });
  }
}

function asLockManager(fake: FakeLocks): LockManager {
  return fake as unknown as LockManager;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('acquireVaultLease', () => {
  it('sin Web Locks no hay lock y la app sigue como siempre', async () => {
    const lease = await acquireVaultLease(() => undefined, null);
    expect(lease.gate).toBeUndefined();
    expect(() => { lease.release(); }).not.toThrow();
  });

  it('si Web Locks falla, tampoco se impide desbloquear', async () => {
    const broken = { request: () => { throw new Error('roto'); } } as unknown as LockManager;
    let lost = 0;
    const lease = await acquireVaultLease(() => { lost++; }, broken);
    expect(lease.gate).toBeUndefined();
    expect(lost).toBe(0);
  });

  it('gana la última ventana: la primera se entera una sola vez; bloquear suelta el lock', async () => {
    const locks = new FakeLocks();
    const lost = { first: 0, second: 0 };
    const first = await acquireVaultLease(() => { lost.first++; }, asLockManager(locks));
    expect(locks.isHeld(VAULT_LOCK)).toBe(true);
    const second = await acquireVaultLease(() => { lost.second++; }, asLockManager(locks));
    await flush();
    expect(lost).toStrictEqual({ first: 1, second: 0 });
    first.release(); // ya lo había perdido: no pasa nada
    second.release();
    await flush();
    expect(locks.isHeld(VAULT_LOCK)).toBe(false);
    expect(lost).toStrictEqual({ first: 1, second: 0 });
  });

  it('la puerta de escritura espera al que escribe y, con tope, corre igual si no lo consigue', async () => {
    const locks = new FakeLocks();
    const lease = await acquireVaultLease(() => undefined, asLockManager(locks));
    const gate = lease.gate;
    if (gate === undefined) throw new Error('sin puerta');
    // Alguien (la ventana vieja) tiene el lock de escritura y no lo suelta.
    void locks.request(WRITE_LOCK, { mode: 'exclusive' }, () => new Promise(() => undefined));
    const order: string[] = [];
    const late = gate(() => { order.push('corrió'); return Promise.resolve(1); }, 30);
    await expect(late).resolves.toBe(1);
    expect(order).toStrictEqual(['corrió']);
  });
});

describe('VaultStore con una sola ventana', () => {
  async function storeOver(memory: MemoryAdapter, writeGate?: WriteGate): Promise<VaultStore> {
    const store = new VaultStore(memory, key, writeGate === undefined ? {} : { writeGate });
    await store.load();
    return store;
  }

  it('después de revoke ninguna escritura llega al adapter; la que esperaba en la cola tampoco, y revoke espera a que la cola quede libre', async () => {
    const memory = new MemoryAdapter();
    const store = await storeOver(memory);
    const before = memory.dump();
    const queued = store.createAccount({ name: 'Cuenta en la cola', type: 'cash', currency: 'ARS' });
    await store.revoke();
    await expect(queued).rejects.toBeInstanceOf(VaultOpenedElsewhereError);
    await expect(store.createAccount({ name: 'Otra', type: 'cash', currency: 'ARS' })).rejects.toBeInstanceOf(
      VaultOpenedElsewhereError,
    );
    await expect(store.deleteTransaction('no-existe')).rejects.toBeInstanceOf(VaultOpenedElsewhereError);
    expect(memory.dump()).toStrictEqual(before);
    // Leer sigue andando.
    expect(store.getSnapshot().accounts.length).toBe(DEFAULT_ACCOUNTS.length);
  });

  it('la lectura inicial y cada escritura pasan por la puerta; la migración dentro de load() no la pide de nuevo', async () => {
    const memory = new MemoryAdapter();
    await storeOver(memory);
    const settings = new EncryptedRepo<VaultSettings>(memory, key, 'settings', (value) => value as VaultSettings);
    const ops: WriteOp[] = [await settings.preparePut({ id: SETTINGS_ID, dataVersion: 10 })];
    await memory.transaction(ops); // fuerza la migración a la 11 dentro de load()
    let calls = 0;
    const gate: WriteGate = (task) => {
      calls++;
      return task();
    };
    const store = await storeOver(memory, gate);
    expect(calls).toBe(1);
    await store.createAccount({ name: 'Con puerta', type: 'cash', currency: 'ARS' });
    expect(calls).toBe(2);
  });

  it('si la ventana se revocó mientras esperaba la puerta, la escritura no llega', async () => {
    const memory = new MemoryAdapter();
    let open: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      open = resolve;
    });
    await storeOver(memory);
    const gated = new VaultStore(memory, key, {
      writeGate: async (task) => {
        await waiting;
        return task();
      },
    });
    // Sin load(): el snapshot vacío alcanza para crear una cuenta.
    const write = gated.createAccount({ name: 'Tarde', type: 'cash', currency: 'ARS' });
    await flush();
    const revoked = gated.revoke();
    open();
    await expect(write).rejects.toBeInstanceOf(VaultOpenedElsewhereError);
    await revoked;
    expect((await memory.getAll('accounts')).length).toBe(DEFAULT_ACCOUNTS.length);
  });
});
