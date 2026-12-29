import { useRef, useState } from 'react';
import { useSession } from '../app';
import type { PreparedBackup, VaultSnapshot } from '../app';
import { formatDayLabel } from '../domain';
import { exportErrorMessage } from './error-messages';
import { Icon } from './icons';
import { OpenBackupFlow, useBackupFlow } from './OpenBackupFlow';

/** Cuánto vive la URL `blob:` de la descarga: revocarla enseguida puede cortarla en algunos navegadores. */
const DOWNLOAD_URL_TTL_MS = 60_000;

function canShareFile(file: File): boolean {
  try {
    return 'canShare' in navigator && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

interface Prepared {
  readonly backup: PreparedBackup;
  readonly canShare: boolean;
}

/**
 * Preparar el backup y ofrecerlo. Son dos toques: iOS exige que `share()` se llame durante el
 * gesto, y cifrar y verificar antes podría vencerlo. Con el archivo ya listo, el segundo toque
 * llama a `share()` sin esperar nada.
 */
function ExportPanel() {
  const { exportBackup, markBackupShared } = useSession();
  const runningRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function prepare(): Promise<void> {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setPrepared(null);
    setNotice(null);
    setError(null);
    try {
      const backup = await exportBackup();
      setPrepared({ backup, canShare: canShareFile(backup.file) });
    } catch {
      setError(exportErrorMessage());
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }

  async function share(file: File): Promise<void> {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      // Lo primero del gesto: nada asincrónico antes de share().
      await navigator.share({ files: [file] });
      // "Se compartió", no "se guardó": la app no ve qué elegiste en la hoja.
      await markBackupShared();
      setNotice('Listo. Fijate que el archivo haya quedado en Archivos o en iCloud Drive.');
    } catch (e) {
      if (!isAbort(e)) setError('No se pudo abrir la hoja de compartir. Probá con «Descargar el archivo».');
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }

  function download(file: File): void {
    if (runningRef.current) return;
    // Una descarga no abre conexiones: no pasa por `connect-src`.
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, DOWNLOAD_URL_TTL_MS);
    // Tampoco se puede saber si se guardó: se marca al tocar.
    void markBackupShared();
    setNotice('Guardá el archivo en un lugar fuera de este dispositivo.');
  }

  return (
    <div className="backup-export">
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          void prepare();
        }}
      >
        {busy && prepared === null ? 'Preparando…' : 'Preparar backup'}
      </button>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {prepared !== null && (
        <>
          <p className="status" role="status">
            Backup listo: {plural(prepared.backup.transactions, 'movimiento', 'movimientos')},{' '}
            {plural(prepared.backup.cards, 'tarjeta', 'tarjetas')}.
          </p>
          <div className="backup-actions">
            {prepared.canShare && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void share(prepared.backup.file);
                }}
              >
                Guardar en Archivos
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                download(prepared.backup.file);
              }}
            >
              Descargar el archivo
            </button>
          </div>
        </>
      )}
      {notice !== null && <p className="hint">{notice}</p>}
    </div>
  );
}

interface BackupScreenProps {
  readonly snapshot: VaultSnapshot;
  /** Sin él no se pinta «Volver»: el encabezado de la app (R6b) cumple esa función. */
  readonly onBack?: () => void;
}

export function BackupScreen({ snapshot, onBack }: BackupScreenProps) {
  const flow = useBackupFlow();

  if (flow.isOpen) {
    // Sin «Volver»: se sale con Cancelar, que descarta el backup validado.
    return (
      <main className="backup-screen">
        <header className="home-header">
          <h1>Restaurar un backup</h1>
        </header>
        <OpenBackupFlow
          flow={flow}
          beforeReplace={
            <div className="backup-before">
              <p>¿Querés guardar primero un backup de lo que tenés ahora?</p>
              <ExportPanel />
            </div>
          }
        />
      </main>
    );
  }

  return (
    <main className="backup-screen">
      <header className="home-header">
        {onBack !== undefined && (
          <button type="button" className="secondary" onClick={onBack}>
            <Icon name="chevron-left" /> Volver
          </button>
        )}
        <h1>Backup</h1>
      </header>
      <section className="backup-section">
        <p>
          {snapshot.lastBackupOn === null
            ? 'Todavía no hiciste ningún backup.'
            : `Último backup: ${formatDayLabel(snapshot.lastBackupOn)}.`}
        </p>
        <p className="hint">
          El archivo va cifrado con tu frase. Guardalo fuera del iPhone, por ejemplo en iCloud Drive.
        </p>
        <ExportPanel />
      </section>
      <section className="backup-section">
        <h2>Restaurar</h2>
        <p className="hint">Reemplaza los datos de este dispositivo por los de un archivo de backup.</p>
        <button type="button" className="secondary" onClick={flow.open}>
          Restaurar un backup
        </button>
      </section>
    </main>
  );
}
