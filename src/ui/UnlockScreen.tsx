import { useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useSession } from '../app';
import { unlockErrorMessage } from './error-messages';
import { PassphraseInput } from './PassphraseInput';

export function UnlockScreen() {
  const { unlock, carriedError } = useSession();
  const phraseRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    carriedError === null ? null : unlockErrorMessage(carriedError),
  );

  const onSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const phrase = phraseRef.current?.value ?? '';
    setError(null);
    setBusy(true);
    try {
      await unlock(phrase);
    } catch (e) {
      setError(unlockErrorMessage(e));
    } finally {
      if (phraseRef.current) phraseRef.current.value = '';
      setBusy(false);
    }
  };

  return (
    <main>
      <h1>Billetera</h1>
      <form
        onSubmit={(event) => {
          void onSubmit(event);
        }}
      >
        <PassphraseInput label="Frase" name="passphrase" inputRef={phraseRef} disabled={busy} autoFocus />
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy ? 'Desbloqueando…' : 'Desbloquear'}
        </button>
      </form>
    </main>
  );
}
