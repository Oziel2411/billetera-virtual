import { useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useSession } from '../app';
import { unlockErrorMessage } from './error-messages';
import { OpenBackupFlow, useBackupFlow } from './OpenBackupFlow';
import { PassphraseInput } from './PassphraseInput';

const APP_ICON = `${import.meta.env.BASE_URL}icons/icon-192.png`;
// R2b: prueba de Face ID (WebAuthn PRF). Es una página aparte que no toca la bóveda.
// Se borra en R2d o cuando se descarte (docs/PLAN-R2.md, decisión 4).
const PRF_TEST_URL = `${import.meta.env.BASE_URL}test-prf.html`;

export function UnlockScreen() {
  const { unlock, carriedError, migrating } = useSession();
  const phraseRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    carriedError === null ? null : unlockErrorMessage(carriedError),
  );

  const flow = useBackupFlow();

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

  if (flow.isOpen) {
    return (
      <main>
        <h1>Restaurar un backup</h1>
        <OpenBackupFlow flow={flow} />
      </main>
    );
  }

  return (
    <main className="access">
      <section className="access-panel" aria-labelledby="access-title">
        <header className="access-header">
          <img className="access-logo" src={APP_ICON} alt="" width="64" height="64" />
          <h1 id="access-title">Billetera</h1>
        </header>
        <form
          onSubmit={(event) => {
            void onSubmit(event);
          }}
        >
          <PassphraseInput label="Frase" name="passphrase" inputRef={phraseRef} disabled={busy} autoFocus />
          {migrating && (
            <p className="hint" role="status">
              Actualizando la seguridad de tu bóveda. Tarda unos segundos: no cierres la app.
            </p>
          )}
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="access-submit" disabled={busy}>
            {busy ? (migrating ? 'Actualizando la seguridad…' : 'Desbloqueando…') : 'Desbloquear'}
          </button>
        </form>
      </section>
      <nav className="access-links" aria-label="Otras opciones">
        <button type="button" className="link-button" disabled={busy} onClick={flow.open}>
          Restaurar un backup
        </button>
        <a className="access-test-link" href={PRF_TEST_URL}>
          Probar Face ID (prueba)
        </a>
      </nav>
    </main>
  );
}
