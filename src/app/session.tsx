import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { RestoreFailedError } from '../backup';
import { deriveFaceIdKek } from '../crypto';
import type { Bytes } from '../crypto';
import { isRecord, todayIn } from '../domain';
import type { LocalDate } from '../domain';
import { DexieAdapter, VaultExistsError } from '../storage';
import { restoredBackupDate, sealBackup, stageBackup as stageBackupFile, verifySealed } from './backup';
import type { BackupSource, DeviceState, PreparedBackup, StagedBackup, StagedSummary } from './backup';
import {
  FaceIdMismatchError,
  FaceIdSetupInterruptedError,
  InstallGuardError,
  InvalidVaultError,
  NoVaultError,
} from './errors';
import { canCreateVault, detectStandalone } from './install-guard';
import type { InstallContext } from './install-guard';
import { requestPersistence } from './persist';
import type { PersistenceResult } from './persist';
import { useAutoLock } from './use-auto-lock';
import { createPasskey, newPrfSalt, readPrf } from './passkey';
import {
  changePassphrase as changeVaultPassphrase,
  createVault,
  disableFaceId as disableVaultFaceId,
  enableFaceId,
  readFaceIdInfo,
  restoreVault,
  unlockVault,
  unlockVaultWithFaceId,
} from './vault';
import type { FaceIdInfo } from './vault';
import { VaultStore } from './vault-store';

export type SessionStatus =
  | 'checking'
  | 'install-required'
  | 'setup'
  | 'locked'
  | 'unlocked'
  /** Reemplazando la bóveda abierta por un backup: el store viejo ya se descartó. */
  | 'restoring'
  | 'storage-unavailable';

/** La activación de Face ID por pasos (R2d §3.1): crear la passkey, confirmarla, y la frase. */
export type FaceIdStep = 'idle' | 'created' | 'confirmed';

/** Lo que dura una activación, solo en memoria: la KEK de Face ID nunca sale de acá. */
interface Enrollment {
  readonly epoch: number;
  readonly credentialId: Bytes;
  readonly prfSalt: Bytes;
  readonly kek: CryptoKey | null;
}

export interface Session {
  readonly status: SessionStatus;
  readonly persistence: PersistenceResult | null;
  /** Error de carga tras crear la bóveda (queda en `locked`); la pantalla de desbloqueo lo muestra. */
  readonly carriedError: unknown;
  /** Hay un backup validado en memoria (con su clave), esperando la confirmación. */
  readonly staged: boolean;
  /** El desbloqueo está migrando una bóveda v1 a v2 (R2c): la pantalla lo avisa. */
  readonly migrating: boolean;
  /** Uso interno de `useVault`. Devuelve el store solo mientras está desbloqueada. */
  readonly getStore: () => VaultStore | null;
  readonly setup: (passphrase: string) => Promise<void>;
  readonly unlock: (passphrase: string) => Promise<void>;
  readonly lock: () => void;
  /**
   * Cambia la frase de la bóveda abierta (R2c §2.6). Solo vuelve a envolver la DEK. Deja vencido el
   * aviso de backup y bloquea las otras pestañas.
   */
  readonly changePassphrase: (current: string, next: string) => Promise<void>;
  /** Face ID está activado en este dispositivo (se sabe con la bóveda cerrada). */
  readonly faceIdEnabled: boolean;
  /**
   * Entrar con Face ID. Llamala directo en el toque, sin ningún `await` antes: lo primero que hace
   * es el pedido de WebAuthn (T13).
   */
  readonly unlockWithFaceId: () => Promise<void>;
  readonly faceIdStep: FaceIdStep;
  /** Paso 1: crear la passkey. En el toque, como `unlockWithFaceId`. */
  readonly faceIdCreate: () => Promise<void>;
  /** Paso 2: confirmar con Face ID y derivar la KEK. En el toque. */
  readonly faceIdConfirm: () => Promise<void>;
  /** Paso 3: con la frase, guarda la copia de la DEK para Face ID. */
  readonly faceIdActivate: (passphrase: string) => Promise<void>;
  readonly faceIdCancel: () => void;
  /** Borra la copia de Face ID. No pide la frase (decisión 4). */
  readonly disableFaceId: () => Promise<void>;
  /** Arma y verifica un backup de la bóveda abierta. El `File` solo tiene datos cifrados. */
  readonly exportBackup: () => Promise<PreparedBackup>;
  /** Guarda `lastBackupOn` = hoy. Si la app se bloqueó mientras tanto, no hace nada. Nunca lanza. */
  readonly markBackupShared: () => Promise<void>;
  /** Valida un backup con su frase y lo deja en memoria. A la UI le llega solo el resumen. */
  readonly stageBackup: (file: BackupSource, passphrase: string) => Promise<StagedSummary>;
  /** Escribe el backup validado. `replaceExisting` lo pone solo el checkbox de la confirmación. */
  readonly restoreStagedBackup: (replaceExisting: boolean) => Promise<void>;
  /** Descarta el backup validado, incluida su clave. */
  readonly discardStagedBackup: () => void;
}

const SessionContext = createContext<Session | null>(null);

/** Aviso entre pestañas: después de restaurar, las demás se bloquean. No es una conexión de red. */
const CHANNEL_NAME = 'billetera';
const VAULT_REPLACED = { type: 'vault-replaced' } as const;

function isVaultReplaced(data: unknown): boolean {
  return isRecord(data) && data['type'] === VAULT_REPLACED.type;
}

/** En un build de producción el flag no tiene efecto aunque alguien lo setee. */
function currentInstallContext(): InstallContext {
  return {
    standalone: detectStandalone(window),
    allowBrowser: import.meta.env.DEV && import.meta.env.VITE_ALLOW_BROWSER === 'true',
  };
}

/**
 * Después de restaurar, `lastBackupOn` pasa a ser el día del backup restaurado: ese archivo existe y
 * es un backup válido de estos datos. Es una escritura aparte, después de validar y escribir lo
 * del backup: no cambia lo restaurado. Si falla, se ignora y el aviso sigue (falla del lado seguro).
 */
function markRestoredBackup(exportedOn: LocalDate): (store: VaultStore) => Promise<void> {
  return async (store) => {
    const date = restoredBackupDate(store.getSnapshot().lastBackupOn, exportedOn, todayIn(new Date()));
    if (date === null) return;
    try {
      await store.markBackupOn(date);
    } catch {
      // El dato restaurado ya está a salvo: solo queda el aviso.
    }
  };
}

/** El staging quedó viejo: lo descartaron (bloqueo, cancelar) mientras se validaba. */
class StagingDiscardedError extends Error {
  override readonly name = 'StagingDiscardedError';

  constructor() {
    super('Se descartó el backup mientras se validaba.');
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [adapter] = useState(() => new DexieAdapter());
  const [status, setStatus] = useState<SessionStatus>('checking');
  const [persistence, setPersistence] = useState<PersistenceResult | null>(null);
  // La CryptoKey vive solo acá: nunca en el estado de React.
  const keyRef = useRef<CryptoKey | null>(null);
  const storeRef = useRef<VaultStore | null>(null);
  const [carriedError, setCarriedError] = useState<unknown>(null);
  // El backup validado (con su clave y datos descifrados) también vive solo en un ref.
  const stagedRef = useRef<StagedBackup | null>(null);
  const [staged, setStaged] = useState(false);
  const [migrating, setMigrating] = useState(false);
  // Face ID: lo que pide el panel de acceso (no es secreto) y la activación en curso.
  const faceIdRef = useRef<FaceIdInfo | null>(null);
  const [faceIdEnabled, setFaceIdEnabled] = useState(false);
  const enrollmentRef = useRef<Enrollment | null>(null);
  const [faceIdStep, setFaceIdStep] = useState<FaceIdStep>('idle');
  /** Sube con cada descarte: un staging que termina después ya no vale. */
  const stagingGenRef = useRef(0);
  /** Sube con cada bloqueo: una restauración que termina después no abre la bóveda. */
  const lockEpochRef = useRef(0);
  const channelRef = useRef<BroadcastChannel | null>(null);

  /** Vuelve a leer de la meta si Face ID está activado. Nunca lanza: ante la duda, no lo ofrece. */
  const refreshFaceId = useCallback(async () => {
    let info: FaceIdInfo | null;
    try {
      info = await readFaceIdInfo(adapter);
    } catch {
      info = null;
    }
    faceIdRef.current = info;
    setFaceIdEnabled(info !== null);
  }, [adapter]);

  const discardEnrollment = useCallback(() => {
    enrollmentRef.current = null;
    setFaceIdStep('idle');
  }, []);

  useEffect(() => {
    // Una función y no un `let`: se lee después de un `await`.
    const effect = { cancelled: false };
    const isCancelled = () => effect.cancelled;
    adapter
      .getMeta()
      .then(async (meta) => {
        if (isCancelled()) return;
        if (meta !== undefined) {
          // Antes de mostrar el panel: "Entrar con Face ID" no aparece de golpe después.
          await refreshFaceId();
          if (isCancelled()) return;
          setStatus('locked');
        } else {
          setStatus(canCreateVault(currentInstallContext()) ? 'setup' : 'install-required');
        }
      })
      .catch(() => {
        if (!isCancelled()) setStatus('storage-unavailable');
      });
    return () => {
      effect.cancelled = true;
    };
  }, [adapter, refreshFaceId]);

  const discardStagedBackup = useCallback(() => {
    stagingGenRef.current += 1;
    stagedRef.current = null;
    setStaged(false);
  }, []);

  /**
   * Carga los datos ANTES de desbloquear. Si falla, no queda clave ni store. `afterLoad` corre con
   * el store ya cargado y antes de mostrarlo (al restaurar, para que Home no parpadee).
   */
  const open = useCallback(
    async (key: CryptoKey, afterLoad?: (store: VaultStore) => Promise<void>) => {
      const store = new VaultStore(adapter, key);
      await store.load();
      if (afterLoad !== undefined) await afterLoad(store);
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
      const progress = { migrated: false };
      try {
        const key = await unlockVault(adapter, passphrase, {
          onMigrating: () => {
            progress.migrated = true;
            setMigrating(true);
          },
        });
        // La meta cambió: las otras pestañas tienen la clave vieja.
        if (progress.migrated) channelRef.current?.postMessage(VAULT_REPLACED);
        await open(key);
      } finally {
        setMigrating(false);
      }
    },
    [adapter, open],
  );

  const lock = useCallback(() => {
    lockEpochRef.current += 1;
    keyRef.current = null;
    storeRef.current = null; // el snapshot vive en el store: se descarta con él
    discardStagedBackup();
    discardEnrollment();
    setCarriedError(null);
    setStatus('locked');
  }, [discardStagedBackup, discardEnrollment]);

  /**
   * Auto-bloqueo: descarta el staging (y su clave). Con la bóveda abierta, bloquea como siempre;
   * en Setup o en el desbloqueo, la pantalla queda igual y el flujo se cierra solo.
   */
  const autoLock = useCallback(() => {
    lockEpochRef.current += 1;
    discardStagedBackup();
    if (status === 'unlocked') lock();
  }, [status, discardStagedBackup, lock]);

  /** Otra pestaña restauró un backup: la bóveda cambió debajo de esta. */
  const onVaultReplaced = useCallback(() => {
    lockEpochRef.current += 1;
    keyRef.current = null;
    storeRef.current = null;
    discardStagedBackup();
    discardEnrollment();
    void refreshFaceId();
    setCarriedError(null);
    setStatus((current) => (current === 'checking' || current === 'storage-unavailable' ? current : 'locked'));
  }, [discardStagedBackup, discardEnrollment, refreshFaceId]);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (isVaultReplaced(event.data)) onVaultReplaced();
    };
    channelRef.current = channel;
    return () => {
      channelRef.current = null;
      channel.close();
    };
  }, [onVaultReplaced]);

  const exportBackup = useCallback(async (): Promise<PreparedBackup> => {
    const store = storeRef.current;
    const key = keyRef.current;
    if (store === null || key === null) throw new NoVaultError();
    const meta = await adapter.getMeta();
    if (meta === undefined) throw new NoVaultError();
    if (meta.cryptoVersion !== 2) throw new InvalidVaultError();
    const data = await store.exportData();
    const file = await sealBackup(data, key, meta, todayIn(new Date()));
    await verifySealed(file, key, data);
    return { file, transactions: data.transactions.length, cards: data.cards.length };
  }, [adapter]);

  const changePassphrase = useCallback(
    async (current: string, next: string): Promise<void> => {
      const store = storeRef.current;
      if (store === null) throw new NoVaultError();
      await changeVaultPassphrase(adapter, current, next);
      channelRef.current?.postMessage(VAULT_REPLACED);
      try {
        await store.clearBackupMark();
      } catch {
        // La frase ya cambió: si falla, solo queda el aviso de backup como estaba.
      }
    },
    [adapter],
  );

  const unlockWithFaceId = useCallback(async (): Promise<void> => {
    const info = faceIdRef.current;
    if (info === null) throw new FaceIdMismatchError();
    // Lo primero: el pedido de WebAuthn, dentro del toque.
    const prf = await readPrf(info.credentialId, info.prfSalt);
    let key: CryptoKey;
    try {
      key = await unlockVaultWithFaceId(adapter, prf, info.credentialId);
    } finally {
      prf.fill(0);
    }
    setCarriedError(null);
    await open(key);
  }, [adapter, open]);

  /** La activación sigue viva: la misma época de bloqueo y la bóveda abierta. */
  const currentEnrollment = useCallback((expected: Enrollment | null): Enrollment => {
    const current = enrollmentRef.current;
    if (current === null || current !== expected || current.epoch !== lockEpochRef.current || storeRef.current === null) {
      throw new FaceIdSetupInterruptedError();
    }
    return current;
  }, []);

  const faceIdCreate = useCallback(async (): Promise<void> => {
    const epoch = lockEpochRef.current;
    const prfSalt = newPrfSalt();
    const credentialId = await createPasskey(prfSalt);
    if (epoch !== lockEpochRef.current || storeRef.current === null) throw new FaceIdSetupInterruptedError();
    enrollmentRef.current = { epoch, credentialId, prfSalt, kek: null };
    setFaceIdStep('created');
  }, []);

  const faceIdConfirm = useCallback(async (): Promise<void> => {
    const enrollment = enrollmentRef.current;
    if (enrollment === null) throw new FaceIdSetupInterruptedError();
    const prf = await readPrf(enrollment.credentialId, enrollment.prfSalt);
    let kek: CryptoKey;
    try {
      kek = await deriveFaceIdKek(prf);
    } finally {
      prf.fill(0);
    }
    currentEnrollment(enrollment);
    enrollmentRef.current = { ...enrollment, kek };
    setFaceIdStep('confirmed');
  }, [currentEnrollment]);

  const faceIdActivate = useCallback(
    async (passphrase: string): Promise<void> => {
      const enrollment = currentEnrollment(enrollmentRef.current);
      const kek = enrollment.kek;
      if (kek === null) throw new FaceIdSetupInterruptedError();
      await enableFaceId(adapter, passphrase, {
        credentialId: enrollment.credentialId,
        prfSalt: enrollment.prfSalt,
        kek,
      });
      discardEnrollment();
      channelRef.current?.postMessage(VAULT_REPLACED);
      await refreshFaceId();
    },
    [adapter, currentEnrollment, discardEnrollment, refreshFaceId],
  );

  const disableFaceId = useCallback(async (): Promise<void> => {
    if (storeRef.current === null) throw new NoVaultError();
    await disableVaultFaceId(adapter);
    channelRef.current?.postMessage(VAULT_REPLACED);
    await refreshFaceId();
  }, [adapter, refreshFaceId]);

  const markBackupShared = useCallback(async (): Promise<void> => {
    const store = storeRef.current;
    if (store === null) return; // se bloqueó con la hoja abierta: el aviso sigue (falla del lado seguro)
    try {
      await store.markBackup(new Date());
    } catch {
      // Igual que arriba: el archivo compartido es válido, solo queda el aviso.
    }
  }, []);

  const describeDevice = useCallback(async (): Promise<{ device: DeviceState; deviceTransactions: number | null }> => {
    const store = storeRef.current;
    if (store !== null) return { device: 'vault', deviceTransactions: store.getSnapshot().transactions.length };
    if ((await adapter.getMeta()) !== undefined) return { device: 'vault', deviceTransactions: null };
    return { device: (await adapter.countRecords()) > 0 ? 'orphans' : 'empty', deviceTransactions: null };
  }, [adapter]);

  const stageBackup = useCallback(
    async (file: BackupSource, passphrase: string): Promise<StagedSummary> => {
      discardStagedBackup();
      const generation = stagingGenRef.current;
      const result = await stageBackupFile(file, passphrase);
      const device = await describeDevice();
      if (generation !== stagingGenRef.current) throw new StagingDiscardedError();
      stagedRef.current = result;
      setStaged(true);
      return { ...result.summary, ...device };
    },
    [discardStagedBackup, describeDevice],
  );

  const restoreStagedBackup = useCallback(
    async (replaceExisting: boolean): Promise<void> => {
      const staging = stagedRef.current;
      if (staging === null) throw new StagingDiscardedError();
      const epoch = lockEpochRef.current;
      const ctx = currentInstallContext();
      const oldStore = storeRef.current;
      if (oldStore !== null) {
        // Desde la bóveda abierta: lo que no puede pasar se rechaza antes de descartar nada.
        if (!canCreateVault(ctx)) throw new InstallGuardError();
        if (!replaceExisting) throw new VaultExistsError();
        keyRef.current = null;
        storeRef.current = null;
        setCarriedError(null);
        setStatus('restoring');
        // Una escritura pendiente del store viejo no puede caer en la bóveda nueva.
        await oldStore.whenIdle();
      }
      try {
        await restoreVault(adapter, staging, ctx, { replaceExisting });
      } catch (error) {
        if (oldStore !== null) {
          // La escritura es atómica: el dispositivo quedó como estaba, con la frase de antes.
          discardStagedBackup();
          setCarriedError(new RestoreFailedError(error));
          setStatus('locked');
        }
        throw error;
      }
      channelRef.current?.postMessage(VAULT_REPLACED);
      // El backup no trae la copia de Face ID: restaurar la apaga (decisión 4).
      void refreshFaceId();
      // Ahora hay una bóveda: si algo falla de acá en adelante, la pantalla es la de desbloqueo.
      // 'restoring' en el mismo paso que el descarte: Setup o Desbloqueo no reaparecen mientras se
      // abre la bóveda nueva, y un error de carga llega a un desbloqueo recién montado.
      discardStagedBackup();
      if (epoch !== lockEpochRef.current) {
        setCarriedError(null);
        setStatus('locked');
        return;
      }
      setStatus('restoring');
      try {
        await open(staging.key, markRestoredBackup(staging.summary.exportedOn));
      } catch (error) {
        setCarriedError(error);
        setStatus('locked');
        throw error;
      }
    },
    [adapter, discardStagedBackup, open, refreshFaceId],
  );

  const getStore = useCallback(() => storeRef.current, []);

  useAutoLock(status === 'unlocked' || staged, autoLock);

  const value = useMemo<Session>(
    () => ({
      status,
      persistence,
      carriedError,
      staged,
      migrating,
      getStore,
      setup,
      unlock,
      lock,
      changePassphrase,
      faceIdEnabled,
      unlockWithFaceId,
      faceIdStep,
      faceIdCreate,
      faceIdConfirm,
      faceIdActivate,
      faceIdCancel: discardEnrollment,
      disableFaceId,
      exportBackup,
      markBackupShared,
      stageBackup,
      restoreStagedBackup,
      discardStagedBackup,
    }),
    [
      status,
      persistence,
      carriedError,
      staged,
      migrating,
      getStore,
      setup,
      unlock,
      lock,
      changePassphrase,
      faceIdEnabled,
      unlockWithFaceId,
      faceIdStep,
      faceIdCreate,
      faceIdConfirm,
      faceIdActivate,
      discardEnrollment,
      disableFaceId,
      exportBackup,
      markBackupShared,
      stageBackup,
      restoreStagedBackup,
      discardStagedBackup,
    ],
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
