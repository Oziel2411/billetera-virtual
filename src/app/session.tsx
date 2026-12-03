import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DexieAdapter } from '../storage';
import { canCreateVault, detectStandalone } from './install-guard';
import type { InstallContext } from './install-guard';
import { requestPersistence } from './persist';
import type { PersistenceResult } from './persist';
import { useAutoLock } from './use-auto-lock';
import { createVault, unlockVault } from './vault';
import { VaultStore } from './vault-store';

export type SessionStatus =
  | 'checking'
  | 'install-required'
  | 'setup'
  | 'locked'
  | 'unlocked'
  | 'storage-unavailable';

export interface Session {
  readonly status: SessionStatus;
  readonly persistence: PersistenceResult | null;
  /** Error de carga tras crear la bóveda (queda en `locked`); la pantalla de desbloqueo lo muestra. */
  readonly carriedError: unknown;
  /** Uso interno de `useVault`. Devuelve el store solo mientras está desbloqueada. */
  readonly getStore: () => VaultStore | null;
  readonly setup: (passphrase: string) => Promise<void>;
  readonly unlock: (passphrase: string) => Promise<void>;
  readonly lock: () => void;
}

const SessionContext = createContext<Session | null>(null);

/** En un build de producción el flag no tiene efecto aunque alguien lo setee. */
function currentInstallContext(): InstallContext {
  return {
    standalone: detectStandalone(window),
    allowBrowser: import.meta.env.DEV && import.meta.env.VITE_ALLOW_BROWSER === 'true',
  };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [adapter] = useState(() => new DexieAdapter());
  const [status, setStatus] = useState<SessionStatus>('checking');
  const [persistence, setPersistence] = useState<PersistenceResult | null>(null);
  // La CryptoKey vive solo acá: nunca en el estado de React.
  const keyRef = useRef<CryptoKey | null>(null);
  const storeRef = useRef<VaultStore | null>(null);
  const [carriedError, setCarriedError] = useState<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    adapter
      .getMeta()
      .then((meta) => {
        if (cancelled) return;
        if (meta !== undefined) {
          setStatus('locked');
        } else {
          setStatus(canCreateVault(currentInstallContext()) ? 'setup' : 'install-required');
        }
      })
      .catch(() => {
        if (!cancelled) setStatus('storage-unavailable');
      });
    return () => {
      cancelled = true;
    };
  }, [adapter]);

  /** Carga los datos ANTES de desbloquear. Si falla, no queda clave ni store. */
  const open = useCallback(
    async (key: CryptoKey) => {
      const store = new VaultStore(adapter, key);
      await store.load();
      keyRef.current = key;
      storeRef.current = store;
      setCarriedError(null);
      setStatus('unlocked');
      setPersistence(await requestPersistence());
    },
    [adapter],
  );

  const setup = useCallback(
    async (passphrase: string) => {
      const key = await createVault(adapter, passphrase, currentInstallContext());
      try {
        await open(key);
      } catch (error) {
        // La bóveda ya existe: a partir de acá es 'locked', no 'setup'.
        setCarriedError(error);
        setStatus('locked');
        throw error;
      }
    },
    [adapter, open],
  );

  const unlock = useCallback(
    async (passphrase: string) => {
      setCarriedError(null);
      await open(await unlockVault(adapter, passphrase));
    },
    [adapter, open],
  );

  const lock = useCallback(() => {
    keyRef.current = null;
    storeRef.current = null; // el snapshot vive en el store: se descarta con él
    setCarriedError(null);
    setStatus('locked');
  }, []);

  const getStore = useCallback(() => storeRef.current, []);

  useAutoLock(status === 'unlocked', lock);

  const value = useMemo<Session>(
    () => ({ status, persistence, carriedError, getStore, setup, unlock, lock }),
    [status, persistence, carriedError, getStore, setup, unlock, lock],
  );
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) {
    throw new Error('useSession se usa dentro de SessionProvider.');
  }
  return session;
}
