// Abrir la bóveda con el lock de "una sola ventana" (revisión de F11b). Aparte de session.tsx para poder testearlo.
import type { StorageAdapter } from '../storage';
import { VaultOpenedElsewhereError } from './errors';
import { acquireVaultLease } from './vault-lock';
import type { VaultLease } from './vault-lock';
import { VaultStore } from './vault-store';

export interface OpenedVault {
  readonly store: VaultStore;
  readonly lease: VaultLease;
}

/**
 * Toma el lock, carga y corre `afterLoad`. Si otra ventana se queda con la billetera en cualquier momento del camino
 * (antes, durante la carga o durante `afterLoad`), esta no se abre: el store queda revocado (no escribe más), el
 * lock se suelta y lanza `VaultOpenedElsewhereError`. Después de abrir, quien llama mira `lease.isLost()`: la
 * pérdida pudo llegar entre que esto termina y que la escucha.
 */
export async function openVaultStore(
  adapter: StorageAdapter,
  key: CryptoKey,
  afterLoad?: (store: VaultStore) => Promise<void>,
  locks?: LockManager | null,
): Promise<OpenedVault> {
  const state: { lost: boolean; store: VaultStore | null } = { lost: false, store: null };
  const onLost = (): void => {
    state.lost = true;
    if (state.store !== null) void state.store.revoke();
  };
  const lease = locks === undefined ? await acquireVaultLease(onLost) : await acquireVaultLease(onLost, locks);
  const fail = (): never => {
    lease.release();
    throw new VaultOpenedElsewhereError();
  };
  if (state.lost) fail();
  const store = new VaultStore(adapter, key, lease.gate === undefined ? {} : { writeGate: lease.gate });
  state.store = store;
  try {
    await store.load();
    if (state.lost) fail();
    if (afterLoad !== undefined) await afterLoad(store);
  } catch (error) {
    lease.release();
    // Una escritura de la carga rechazada por la pérdida, o cualquier error después de perderla: es la pérdida.
    if (state.lost || error instanceof VaultOpenedElsewhereError) throw new VaultOpenedElsewhereError();
    throw error;
  }
  if (state.lost) fail();
  return { store, lease };
}
