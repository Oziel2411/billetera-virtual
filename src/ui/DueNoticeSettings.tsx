import { useRef, useState } from 'react';
import type { VaultSnapshot, VaultStore } from '../app';
import { DUE_NOTICE_OPTIONS } from '../domain';

interface DueNoticeSettingsProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
}

/** Con cuántos días de anticipación se avisa un vencimiento (docs/PLAN-F11.md, D11). Se guarda al tocar. */
export function DueNoticeSettings({ snapshot, store }: DueNoticeSettingsProps) {
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(days: number): Promise<void> {
    if (busyRef.current || days === snapshot.dueNoticeDays) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await store.setDueNoticeDays(days);
    } catch {
      setError('No se pudo guardar. Probá de nuevo.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="settings-card" aria-labelledby="settings-dues">
      <h2 id="settings-dues">Avisos de vencimiento</h2>
      <p className="hint" id="settings-dues-hint">
        ¿Cuántos días antes querés que te avise? En Inicio, lo que vence en ese plazo aparece resaltado en Próximos pagos.
      </p>
      <div className="due-options" role="group" aria-labelledby="settings-dues" aria-describedby="settings-dues-hint">
        {DUE_NOTICE_OPTIONS.map((days) => (
          <button
            key={days}
            type="button"
            className="chip"
            aria-pressed={snapshot.dueNoticeDays === days}
            disabled={busy}
            onClick={() => void choose(days)}
          >
            {days}
            <span className="visually-hidden"> días antes</span>
          </button>
        ))}
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
