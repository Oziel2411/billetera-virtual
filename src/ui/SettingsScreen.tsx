import { useId, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useSession } from '../app';
import { MIN_PASSPHRASE_CODEPOINTS, normalizePassphrase, passphraseLength } from '../crypto';
import { passphraseChangeErrorMessage } from './error-messages';
import { PassphraseInput } from './PassphraseInput';
import { lengthStatusFromCount } from './passphrase-hint';

/** Ajustes (R2c §2.7): cambiar la frase. Face ID se suma en R2d. */
export function SettingsScreen() {
  return (
    <main className="settings-screen">
      <header className="home-header">
        <h1>Ajustes</h1>
      </header>
      <ChangePassphrase />
    </main>
  );
}

function ChangePassphrase() {
  const { changePassphrase } = useSession();
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const hintId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  // Solo el largo de la frase nueva: ninguna frase pasa por el estado de React.
  const [length, setLength] = useState(0);
  const status = lengthStatusFromCount(length, MIN_PASSPHRASE_CODEPOINTS);

  const clearInputs = () => {
    for (const ref of [currentRef, nextRef, confirmRef]) {
      if (ref.current) ref.current.value = '';
    }
    setLength(0);
  };

  const onSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busyRef.current) return;
    const current = currentRef.current?.value ?? '';
    const next = nextRef.current?.value ?? '';
    const confirmation = confirmRef.current?.value ?? '';
    setError(null);
    setDone(false);
    if (passphraseLength(next) < MIN_PASSPHRASE_CODEPOINTS) {
      setError(`La frase nueva tiene que tener al menos ${String(MIN_PASSPHRASE_CODEPOINTS)} caracteres.`);
      return;
    }
    if (normalizePassphrase(next) !== normalizePassphrase(confirmation)) {
      setError('Las dos frases nuevas no coinciden.');
      return;
    }
    if (normalizePassphrase(next) === normalizePassphrase(current)) {
      setError('La frase nueva es igual a la actual.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      await changePassphrase(current, next);
      setDone(true);
    } catch (e) {
      setError(passphraseChangeErrorMessage(e));
    } finally {
      clearInputs();
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section className="settings-card" aria-labelledby="settings-passphrase">
      <h2 id="settings-passphrase">Cambiar la frase</h2>
      <p className="hint">
        Tus datos no se vuelven a cifrar: cambia la llave que los abre. Los backups que ya hiciste se siguen
        abriendo con la frase vieja.
      </p>
      <form
        onSubmit={(event) => {
          void onSubmit(event);
        }}
      >
        <PassphraseInput label="Frase actual" name="current-passphrase" inputRef={currentRef} disabled={busy} />
        <div className="field-with-hint">
          <PassphraseInput
            label="Frase nueva"
            name="new-passphrase"
            inputRef={nextRef}
            disabled={busy}
            describedBy={hintId}
            onInput={(event) => {
              setLength(passphraseLength(event.currentTarget.value));
            }}
          />
          <p id={hintId} className={status.ok ? 'length-hint ok' : 'length-hint'} aria-live="polite">
            {status.text}
          </p>
        </div>
        <PassphraseInput label="Repetí la frase nueva" name="confirm-passphrase" inputRef={confirmRef} disabled={busy} />
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {done && (
          <p className="success" role="status">
            Listo, la frase cambió. Hacé un backup nuevo: los anteriores se abren con la frase vieja.
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy ? 'Cambiando la frase…' : 'Cambiar la frase'}
        </button>
      </form>
    </section>
  );
}
