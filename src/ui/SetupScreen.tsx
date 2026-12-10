import { useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useSession } from '../app';
import { MIN_PASSPHRASE_CODEPOINTS, normalizePassphrase, passphraseLength } from '../crypto';
import { setupErrorMessage } from './error-messages';
import { OpenBackupFlow, useBackupFlow } from './OpenBackupFlow';
import { PassphraseInput } from './PassphraseInput';

export function SetupScreen() {
  const { setup } = useSession();
  const phraseRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flow = useBackupFlow();

  const clearInputs = () => {
    if (phraseRef.current) phraseRef.current.value = '';
    if (confirmRef.current) confirmRef.current.value = '';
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
        <h1>Restaurar un backup</h1>
        <OpenBackupFlow flow={flow} />
      </main>
    );
  }

  return (
    <main>
      <h1>Creá tu bóveda</h1>
      <p className="warning">Si olvidás esta frase, perdés tus datos. No hay recuperación.</p>
      <form
        onSubmit={(event) => {
          void onSubmit(event);
        }}
      >
        <PassphraseInput label="Frase" name="passphrase" inputRef={phraseRef} disabled={busy} autoFocus />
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
        <button type="submit" disabled={busy}>
          {busy ? 'Generando clave…' : 'Crear bóveda'}
        </button>
      </form>
      <section className="backup-section">
        <p className="hint">¿Ya tenés un backup? Restauralo en lugar de crear una bóveda nueva.</p>
        <button type="button" className="secondary" disabled={busy} onClick={flow.open}>
          Restaurar un backup
        </button>
      </section>
    </main>
  );
}
