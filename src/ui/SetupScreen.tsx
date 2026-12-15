import { useId, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useSession } from '../app';
import { MIN_PASSPHRASE_CODEPOINTS, normalizePassphrase, passphraseLength } from '../crypto';
import { setupErrorMessage } from './error-messages';
import { OpenBackupFlow, ViewingClosedNotice, useBackupFlow } from './OpenBackupFlow';
import { PassphraseInput } from './PassphraseInput';
import { lengthStatusFromCount } from './passphrase-hint';

const APP_ICON = `${import.meta.env.BASE_URL}icons/icon-192.png`;

export function SetupScreen() {
  const { setup } = useSession();
  const phraseRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Solo el largo: la frase no pasa por el estado de React.
  const [length, setLength] = useState(0);
  const flow = useBackupFlow();
  const status = lengthStatusFromCount(length, MIN_PASSPHRASE_CODEPOINTS);

  const clearInputs = () => {
    if (phraseRef.current) phraseRef.current.value = '';
    if (confirmRef.current) confirmRef.current.value = '';
    // Asignar value no dispara `input`: el contador se reinicia a mano.
    setLength(0);
  };

  const onSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const phrase = phraseRef.current?.value ?? '';
    const confirmation = confirmRef.current?.value ?? '';
    setError(null);
    if (!understood) {
      setError('Tenés que confirmar que entendés que no hay recuperación.');
      clearInputs();
      return;
    }
    if (passphraseLength(phrase) < MIN_PASSPHRASE_CODEPOINTS) {
      setError(`La frase tiene que tener al menos ${String(MIN_PASSPHRASE_CODEPOINTS)} caracteres.`);
      clearInputs();
      return;
    }
    if (normalizePassphrase(phrase) !== normalizePassphrase(confirmation)) {
      setError('Las dos frases no coinciden.');
      clearInputs();
      return;
    }
    setBusy(true);
    try {
      await setup(phrase);
    } catch (e) {
      setError(setupErrorMessage(e));
    } finally {
      clearInputs();
      setBusy(false);
    }
  };

  if (flow.isOpen) {
    return (
      <main>
        <h1>{flow.mode === 'view' ? 'Ver un backup' : 'Restaurar un backup'}</h1>
        <OpenBackupFlow flow={flow} mode={flow.mode} />
      </main>
    );
  }

  return (
    <main className="access">
      <section className="access-panel" aria-labelledby="setup-title">
        <header className="access-header">
          <img className="access-logo" src={APP_ICON} alt="" width="64" height="64" />
          <h1 id="setup-title">Creá tu bóveda</h1>
        </header>
        <p className="warning">Si olvidás esta frase, perdés tus datos. No hay recuperación.</p>
        <form
          onSubmit={(event) => {
            void onSubmit(event);
          }}
        >
          <div className="field-with-hint">
            <PassphraseInput
              label="Frase"
              name="passphrase"
              inputRef={phraseRef}
              disabled={busy}
              autoFocus
              describedBy={hintId}
              onInput={(event) => {
                setLength(passphraseLength(event.currentTarget.value));
              }}
            />
            <p id={hintId} className={status.ok ? 'length-hint ok' : 'length-hint'} aria-live="polite">
              {status.text}
            </p>
          </div>
          <PassphraseInput label="Repetí la frase" name="confirmation" inputRef={confirmRef} disabled={busy} />
          <label className="check">
            <input
              type="checkbox"
              checked={understood}
              disabled={busy}
              onChange={(event) => {
                setUnderstood(event.target.checked);
              }}
            />
            <span>Entiendo</span>
          </label>
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="access-submit" disabled={busy}>
            {busy ? 'Generando clave…' : 'Crear bóveda'}
          </button>
        </form>
      </section>
      <nav className="access-links" aria-label="Otras opciones">
        <p className="hint">¿Ya tenés un backup? Restauralo en lugar de crear una bóveda nueva.</p>
        <button type="button" className="link-button" disabled={busy} onClick={flow.open}>
          Restaurar un backup
        </button>
        <button type="button" className="link-button" disabled={busy} onClick={flow.openView}>
          Ver un backup
        </button>
        <ViewingClosedNotice />
      </nav>
    </main>
  );
}
