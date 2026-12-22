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
  ReadOnlyVaultError,
  VaultOpenedElsewhereError,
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
import { openVaultStore } from './open-vault';
import type { VaultLease } from './vault-lock';
import type { VaultStore } from './vault-store';
import { openViewer } from './viewer';
import type { ViewedBackup } from './viewer';

export type SessionStatus =
  | 'checking'
  | 'install-required'
  | 'setup'
  | 'locked'
  | 'unlocked'
  /** Reemplazando la bóveda abierta por un backup: el store viejo ya se descartó. */
  | 'restoring'
  /** Un backup abierto en modo consulta (F8b): solo lectura, solo en memoria. */
  | 'viewing'
  | 'storage-unavailable';

/** En la consulta, oculta puede quedar tanto como sin uso (docs/PLAN-F8b.md, decisión 7). */
const VIEWING_BACKGROUND_MS = 300_000;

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
  /**
   * Valida un backup con su frase y lo abre en modo consulta (F8b): pasa a `'viewing'`. No toca
   * IndexedDB: ni siquiera mira qué hay en el dispositivo.
   */
  readonly openBackupForViewing: (file: BackupSource, passphrase: string) => Promise<void>;
  /** Cierra la consulta, descarta todo y vuelve a la pantalla que corresponde al dispositivo. */
  readonly closeViewing: () => void;
  /** Uso interno de `useViewedBackup`. Devuelve la consulta solo en `'viewing'`. */
  readonly getViewer: () => ViewedBackup | null;
  /** La última consulta la cerró el auto-bloqueo: la pantalla a la que se volvió lo avisa. */
  readonly viewingExpired: boolean;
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
  /** El lock de "una sola ventana desbloqueada" (revisión de F11b). `null` si está bloqueada o en consulta. */
  const leaseRef = useRef<VaultLease | null>(null);
  /** Lo que hace esta ventana si otra desbloquea: lo completa `lock`, que se define más abajo. */
  const takenOverRef = useRef<(lease: VaultLease) => void>(() => undefined);
  // La consulta (F8b), aparte de `storeRef` y `keyRef`, que quedan en `null`: las funciones que
  // escriben en la bóveda del dispositivo ven "no hay bóveda" (docs/PLAN-F8b.md §1.2).
  const viewRef = useRef<ViewedBackup | null>(null);
  const [viewingExpired, setViewingExpired] = useState(false);

  /** Segunda barrera: mientras hay una consulta, nada de lo que escribe en el dispositivo corre. */
  const assertNotViewing = useCallback(() => {
    if (viewRef.current !== null) throw new ReadOnlyVaultError();
  }, []);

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

  /**
   * Mira el dispositivo y pasa a la pantalla que corresponde: desbloqueo, crear la bóveda,
   * instalación o almacenamiento no disponible. Al arrancar y al cerrar una consulta.
   */
  const checkDevice = useCallback(
    (isCancelled: () => boolean): Promise<void> =>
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
        }),
    [adapter, refreshFaceId],
  );

  useEffect(() => {
    // Una función y no un `let`: se lee después de un `await`.
    const effect = { cancelled: false };
    void checkDevice(() => effect.cancelled);
    return () => {
      effect.cancelled = true;
    };
  }, [checkDevice]);

  const discardStagedBackup = useCallback(() => {
    stagingGenRef.current += 1;
    stagedRef.current = null;
    setStaged(false);
  }, []);

  /**
   * Carga los datos ANTES de desbloquear. Si falla, no queda clave ni store. `afterLoad` corre con
   * el store ya cargado y antes de mostrarlo (al restaurar, para que Home no parpadee).
   */
  /**
   * Escucha la pérdida del lock de la ventana abierta: `isLost` cubre la que llegó antes de escuchar, y el resto
   * llega por `whenLost`.
   */
  const watchLease = useCallback((lease: VaultLease) => {
    void lease.whenLost().then(() => {
      takenOverRef.current(lease);
    });
  }, []);

  const open = useCallback(
    async (key: CryptoKey, afterLoad?: (store: VaultStore) => Promise<void>) => {
      // Gana la última ventana que desbloquea: le roba el lock a la otra, que deja de escribir y se bloquea. Sin
      // Web Locks, `gate` es `undefined` y todo sigue como antes.
      leaseRef.current?.release();
      leaseRef.current = null;
      // Si la pierde mientras abre, `openVaultStore` lanza `VaultOpenedElsewhereError` y nada queda abierto.
      const { store, lease } = await openVaultStore(adapter, key, afterLoad);
      leaseRef.current = lease;
      keyRef.current = key;
      storeRef.current = store;
      // La pérdida pudo llegar entre que terminó de abrir y acá: se atiende igual.
      watchLease(lease);
      setCarriedError(null);
      setViewingExpired(false);
      setStatus('unlocked');
      setPersistence(await requestPersistence());
    },
    [adapter, watchLease],
  );

  const setup = useCallback(
    async (passphrase: string) => {
      assertNotViewing();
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
    [adapter, open, assertNotViewing],
  );

  const unlock = useCallback(
    async (passphrase: string) => {
      assertNotViewing();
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
    [adapter, open, assertNotViewing],
  );

  /**
   * Cierra la consulta: suelta el store, la clave y los datos, y vuelve a mirar el dispositivo
   * (docs/PLAN-F8b.md, decisión 11). `expired`: la cerró el auto-bloqueo, y la pantalla lo avisa.
   */
  const closeViewing = useCallback(
    (expired = false) => {
      lockEpochRef.current += 1;
      const epoch = lockEpochRef.current;
      viewRef.current = null;
      setViewingExpired(expired);
      setCarriedError(null);
      setStatus('checking');
      void checkDevice(() => epoch !== lockEpochRef.current || viewRef.current !== null);
    },
    [checkDevice],
  );

  const lock = useCallback(() => {
    // En la consulta no hay bóveda que bloquear: pasar a 'locked' sin mirar podría dejar un
    // desbloqueo en un dispositivo sin bóveda.
    if (viewRef.current !== null) {
      closeViewing();
      return;
    }
    lockEpochRef.current += 1;
    leaseRef.current?.release();
    leaseRef.current = null;
    keyRef.current = null;
    storeRef.current = null; // el snapshot vive en el store: se descarta con él
    discardStagedBackup();
    discardEnrollment();
    setCarriedError(null);
    setStatus('locked');
  }, [closeViewing, discardStagedBackup, discardEnrollment]);

  // Otra ventana desbloqueó: esta deja de aceptar escrituras, espera la que esté en curso y se bloquea con el aviso.
  useEffect(() => {
    takenOverRef.current = (lease: VaultLease): void => {
      if (leaseRef.current !== lease) return;
      const store = storeRef.current;
      void (store === null ? Promise.resolve() : store.revoke()).then(() => {
        if (leaseRef.current !== lease) return;
        lock();
        setCarriedError(new VaultOpenedElsewhereError());
      });
    };
  }, [lock]);

  /**
   * Auto-bloqueo: descarta el staging (y su clave). Con la bóveda abierta, bloquea como siempre;
   * en Setup o en el desbloqueo, la pantalla queda igual y el flujo se cierra solo. Con una
   * consulta abierta, la cierra y la pantalla a la que vuelve lo avisa.
   */
  const autoLock = useCallback(() => {
    if (viewRef.current !== null) {
      closeViewing(true);
      return;
    }
    lockEpochRef.current += 1;
    discardStagedBackup();
    if (status === 'unlocked') lock();
  }, [status, closeViewing, discardStagedBackup, lock]);

  /**
   * Otra pestaña restauró un backup: la bóveda cambió debajo de esta. Una consulta no depende del
   * dispositivo: sigue abierta, y al cerrarla se vuelve a mirar el dispositivo igual.
   */
  const onVaultReplaced = useCallback(() => {
    if (viewRef.current !== null) return;
    lockEpochRef.current += 1;
    leaseRef.current?.release();
    leaseRef.current = null;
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
    assertNotViewing();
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
  }, [adapter, assertNotViewing]);

  const changePassphrase = useCallback(
    async (current: string, next: string): Promise<void> => {
      assertNotViewing();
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
    [adapter, assertNotViewing],
  );

  const unlockWithFaceId = useCallback(async (): Promise<void> => {
    assertNotViewing();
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
  }, [adapter, open, assertNotViewing]);

  /** La activación sigue viva: la misma época de bloqueo y la bóveda abierta. */
  const currentEnrollment = useCallback((expected: Enrollment | null): Enrollment => {
    const current = enrollmentRef.current;
    if (current === null || current !== expected || current.epoch !== lockEpochRef.current || storeRef.current === null) {
      throw new FaceIdSetupInterruptedError();
    }
    return current;
  }, []);

  const faceIdCreate = useCallback(async (): Promise<void> => {
    assertNotViewing();
    const epoch = lockEpochRef.current;
    const prfSalt = newPrfSalt();
    const credentialId = await createPasskey(prfSalt);
    if (epoch !== lockEpochRef.current || storeRef.current === null) throw new FaceIdSetupInterruptedError();
    enrollmentRef.current = { epoch, credentialId, prfSalt, kek: null };
    setFaceIdStep('created');
  }, [assertNotViewing]);

  const faceIdConfirm = useCallback(async (): Promise<void> => {
    assertNotViewing();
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
  }, [currentEnrollment, assertNotViewing]);

  const faceIdActivate = useCallback(
    async (passphrase: string): Promise<void> => {
      assertNotViewing();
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
    [adapter, currentEnrollment, discardEnrollment, refreshFaceId, assertNotViewing],
  );

  const disableFaceId = useCallback(async (): Promise<void> => {
    assertNotViewing();
    if (storeRef.current === null) throw new NoVaultError();
    await disableVaultFaceId(adapter);
    channelRef.current?.postMessage(VAULT_REPLACED);
    await refreshFaceId();
  }, [adapter, refreshFaceId, assertNotViewing]);

  const markBackupShared = useCallback(async (): Promise<void> => {
    if (viewRef.current !== null) return;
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
      assertNotViewing();
      discardStagedBackup();
      const generation = stagingGenRef.current;
      const result = await stageBackupFile(file, passphrase);
      const device = await describeDevice();
      if (generation !== stagingGenRef.current) throw new StagingDiscardedError();
      stagedRef.current = result;
      setStaged(true);
      return { ...result.summary, ...device };
    },
    [discardStagedBackup, describeDevice, assertNotViewing],
  );

  const restoreStagedBackup = useCallback(
    async (replaceExisting: boolean): Promise<void> => {
      assertNotViewing();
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
    [adapter, discardStagedBackup, open, refreshFaceId, assertNotViewing],
  );

  const openBackupForViewing = useCallback(
    async (file: BackupSource, passphrase: string): Promise<void> => {
      assertNotViewing();
      discardStagedBackup();
      const generation = stagingGenRef.current;
      // El pipeline entero de F8a, sin `describeDevice`: la consulta no mira el dispositivo.
      const staging = await stageBackupFile(file, passphrase);
      const viewer = await openViewer(staging);
      if (generation !== stagingGenRef.current) throw new StagingDiscardedError();
      // El staging se suelta acá: nunca entra en `stagedRef`, así que Restaurar no tiene qué escribir.
      viewRef.current = viewer;
      setViewingExpired(false);
      setCarriedError(null);
      setStatus('viewing');
    },
    [discardStagedBackup, assertNotViewing],
  );

  const getStore = useCallback(() => storeRef.current, []);
  const getViewer = useCallback(() => viewRef.current, []);
  const closeViewingByUser = useCallback(() => {
    closeViewing();
  }, [closeViewing]);

  useAutoLock(
    status === 'unlocked' || status === 'viewing' || staged,
    autoLock,
    status === 'viewing' ? VIEWING_BACKGROUND_MS : undefined,
  );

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
      openBackupForViewing,
      closeViewing: closeViewingByUser,
      getViewer,
      viewingExpired,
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
      openBackupForViewing,
      closeViewingByUser,
      getViewer,
      viewingExpired,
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
