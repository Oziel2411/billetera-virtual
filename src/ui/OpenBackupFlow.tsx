import { useEffect, useRef, useState } from 'react';
import type { ReactNode, SyntheticEvent } from 'react';
import { detectStandalone, useSession } from '../app';
import type { DeviceState, StagedSummary } from '../app';
import { formatDayLabel } from '../domain';
import { VaultExistsError } from '../storage';
import { backupErrorMessage } from './error-messages';
import { PassphraseInput } from './PassphraseInput';

export type BackupFlowMode = 'restore' | 'view';

export interface BackupFlow {
  /** El flujo está abierto. Se cierra solo si el auto-bloqueo descartó el backup validado. */
  readonly isOpen: boolean;
  /** El resumen del backup validado; `null` mientras se elige el archivo. */
  readonly summary: StagedSummary | null;
  /** Restaurar, o ver en modo consulta (F8b). */
  readonly mode: BackupFlowMode;
  /** Abre el flujo para restaurar. */
  readonly open: () => void;
  /** Abre el flujo para ver el backup en modo consulta (F8b). */
  readonly openView: () => void;
  /** Cierra el flujo y descarta el backup validado, con su clave. */
  readonly close: () => void;
  readonly setSummary: (summary: StagedSummary) => void;
}

/** Estado del flujo, en la pantalla que lo muestra en lugar de su contenido. */
export function useBackupFlow(): BackupFlow {
  const { staged, discardStagedBackup } = useSession();
  const [opened, setOpened] = useState(false);
  const [summary, setSummary] = useState<StagedSummary | null>(null);
  const [mode, setMode] = useState<BackupFlowMode>('restore');
  // Hubo resumen y ya no hay staging: lo descartó el auto-bloqueo. Derivado, sin efectos.
  const lost = summary !== null && !staged;
  return {
    isOpen: opened && !lost,
    summary: lost ? null : summary,
    mode,
    open: () => {
      setMode('restore');
      setSummary(null);
      setOpened(true);
    },
    openView: () => {
      setMode('view');
      setSummary(null);
      setOpened(true);
    },
    close: () => {
      discardStagedBackup();
      setSummary(null);
      setOpened(false);
    },
    setSummary,
  };
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** "Backup del mar 2 dic: 152 movimientos, 2 tarjetas y 4 cuentas. Último movimiento: lun 1 dic." */
function backupLine(summary: StagedSummary): string {
  const { counts } = summary;
  const parts = `${plural(counts.transactions, 'movimiento', 'movimientos')}, ${plural(counts.cards, 'tarjeta', 'tarjetas')} y ${plural(counts.accounts, 'cuenta', 'cuentas')}`;
  const last =
    summary.lastTransactionOn === null
      ? 'Sin movimientos.'
      : `Último movimiento: ${formatDayLabel(summary.lastTransactionOn)}.`;
  return `Backup del ${formatDayLabel(summary.exportedOn)}: ${parts}. ${last}`;
}

function deviceLine(device: DeviceState, deviceTransactions: number | null): string | null {
  switch (device) {
    case 'empty':
      return null;
    case 'orphans':
      return 'Hay datos en este dispositivo que no se pueden abrir. Restaurar los borra.';
    case 'vault':
      return deviceTransactions === null
        ? 'Se reemplaza la bóveda de este dispositivo, con todo lo que tenga.'
        : `En este dispositivo hay ${plural(deviceTransactions, 'movimiento', 'movimientos')}.`;
    default: {
      const _exhaustive: never = device;
      return _exhaustive;
    }
  }
}

interface Props {
  readonly flow: BackupFlow;
  /**
   * `'restore'` (por defecto): validar, ver el resumen y restaurar. `'view'` (F8b): validar y abrir
   * el backup en modo consulta, sin resumen ni Restaurar (docs/PLAN-F8b.md, decisión 2).
   */
  readonly mode?: BackupFlowMode;
  /** Algo para mostrar antes de reemplazar (desde Backup: preparar uno de lo que hay ahora). */
  readonly beforeReplace?: ReactNode;
}

/**
 * Restaurar un backup: elegir el archivo, la frase, ver el resumen y confirmar. Nada se escribe
 * hasta el último botón, y con datos en el dispositivo hace falta marcar «Entiendo».
 */
export function OpenBackupFlow({ flow, beforeReplace, mode = 'restore' }: Props) {
  const { stageBackup, restoreStagedBackup, discardStagedBackup, openBackupForViewing } = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const phraseRef = useRef<HTMLInputElement>(null);
  const runningRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [understood, setUnderstood] = useState(false);
  /** Si al restaurar apareció una bóveda que antes no estaba, se pide la confirmación. */
  const [deviceOverride, setDeviceOverride] = useState<DeviceState | null>(null);

  // Si el flujo se desmonta sin terminar (bloqueo, cambio de pantalla), no queda nada validado.
  useEffect(() => () => {
    discardStagedBackup();
  }, [discardStagedBackup]);

  const clearPhrase = () => {
    if (phraseRef.current) phraseRef.current.value = '';
  };

  async function openFile(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (runningRef.current) return;
    const file = fileRef.current?.files?.[0];
    const phrase = phraseRef.current?.value ?? '';
    setError(null);
    if (file === undefined) {
      setError('Elegí el archivo del backup.');
      clearPhrase();
      return;
    }
    runningRef.current = true;
    setBusy(true);
    try {
      if (mode === 'view') {
        // Al abrirse, la sesión pasa a 'viewing' y este flujo se desmonta.
        await openBackupForViewing(file, phrase);
        return;
      }
      const summary = await stageBackup(file, phrase);
      setUnderstood(false);
      setDeviceOverride(null);
      flow.setSummary(summary);
    } catch (e) {
      setError(backupErrorMessage(e, { inTab: !detectStandalone(window) }));
    } finally {
      clearPhrase();
      runningRef.current = false;
      setBusy(false);
    }
  }

  async function restore(): Promise<void> {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await restoreStagedBackup(understood);
    } catch (e) {
      if (e instanceof VaultExistsError) setDeviceOverride('vault');
      setError(backupErrorMessage(e));
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }

  const summary = flow.summary;
  if (summary === null) {
    return (
      <form
        className="backup-flow"
        onSubmit={(event) => {
          void openFile(event);
        }}
      >
        <label className="field">
          <span>Archivo del backup</span>
          <input ref={fileRef} type="file" accept=".json,application/json" disabled={busy} />
        </label>
        <PassphraseInput label="Frase del backup" name="backup-passphrase" inputRef={phraseRef} disabled={busy} />
        <p className="hint">Es la frase que tenía la billetera el día que hiciste el backup.</p>
        {mode === 'view' && (
          <p className="hint">Se abre en solo lectura: no se guarda nada en este dispositivo.</p>
        )}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="backup-actions">
          <button type="submit" disabled={busy}>
            {busy ? 'Abriendo…' : 'Abrir el backup'}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={flow.close}>
            Cancelar
          </button>
        </div>
      </form>
    );
  }

  const device = deviceOverride ?? summary.device;
  const replacing = device !== 'empty';
  const onDevice = deviceLine(device, deviceOverride === null ? summary.deviceTransactions : null);
  return (
    <section className="backup-flow backup-confirm" aria-live="polite">
      <h2>{replacing ? 'Reemplazar los datos de este dispositivo' : 'Restaurar este backup'}</h2>
      <p>{backupLine(summary)}</p>
      {onDevice !== null && <p>{onDevice}</p>}
      {replacing ? (
        <p className="warning">
          Se borran los datos actuales y se reemplazan por los del backup. Después vas a desbloquear con
          la frase del backup.
        </p>
      ) : (
        <p>Después vas a desbloquear con la frase del backup.</p>
      )}
      {replacing && beforeReplace}
      {replacing && (
        <label className="check">
          <input
            type="checkbox"
            checked={understood}
            disabled={busy}
            onChange={(event) => {
              setUnderstood(event.target.checked);
            }}
          />
          <span>Entiendo que se borran los datos actuales</span>
        </label>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="backup-actions">
        <button
          type="button"
          disabled={busy || (replacing && !understood)}
          onClick={() => {
            void restore();
          }}
        >
          {busy ? 'Restaurando…' : replacing ? 'Reemplazar' : 'Restaurar'}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={flow.close}>
          Cancelar
        </button>
      </div>
    </section>
  );
}

/** Después de que el auto-bloqueo cerró una consulta (F8b, decisión 7): dice por qué volviste acá. */
export function ViewingClosedNotice() {
  const { viewingExpired } = useSession();
  if (!viewingExpired) return null;
  return (
    <p className="hint" role="status">
      Se cerró el backup después de 5 minutos sin uso.
    </p>
  );
}
