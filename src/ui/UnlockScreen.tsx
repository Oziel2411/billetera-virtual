import { useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useSession } from '../app';
import { faceIdUnlockErrorMessage, unlockErrorMessage } from './error-messages';
import { OpenBackupFlow, ViewingClosedNotice, useBackupFlow } from './OpenBackupFlow';
import { PassphraseInput } from './PassphraseInput';

const APP_ICON = `${import.meta.env.BASE_URL}icons/icon-192.png`;

export function UnlockScreen() {
  const { unlock, unlockWithFaceId, faceIdEnabled, carriedError, migrating } = useSession();
  const phraseRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState<'phrase' | 'face-id' | null>(null);
  const [error, setError] = useState<string | null>(() =>
    carriedError === null ? null : unlockErrorMessage(carriedError),
  );

  const flow = useBackupFlow();

  const onSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    const phrase = phraseRef.current?.value ?? '';
    setError(null);
    setBusy('phrase');
    try {
      await unlock(phrase);
    } catch (e) {
      setError(unlockErrorMessage(e));
    } finally {
      if (phraseRef.current) phraseRef.current.value = '';
      busyRef.current = false;
      setBusy(null);
    }
  };

  /** Sin ningún `await` antes: el pedido de Face ID tiene que salir dentro del toque (T13). */
  const onFaceId = () => {
    if (busyRef.current) return;
    busyRef.current = true;
    const attempt = unlockWithFaceId();
    setError(null);
    setBusy('face-id');
    attempt
      .catch((e: unknown) => {
        setError(faceIdUnlockErrorMessage(e));
      })
      .finally(() => {
        busyRef.current = false;
        setBusy(null);
      });
  };

  if (flow.isOpen) {
    return (
      <main>
        <h1>{flow.mode === 'view' ? 'Ver un backup' : 'Restaurar un backup'}</h1>
        <OpenBackupFlow flow={flow} mode={flow.mode} />
      </main>
    );
  }

  const disabled = busy !== null;

  return (
    <main className="access">
      <section className="access-panel" aria-labelledby="access-title">
        <header className="access-header">
          <img className="access-logo" src={APP_ICON} alt="" width="64" height="64" />
          <h1 id="access-title">Billetera</h1>
        </header>
        {faceIdEnabled && (
          <>
            <button type="button" className="access-submit" disabled={disabled} onClick={onFaceId}>
              {busy === 'face-id' ? 'Esperando Face ID…' : 'Entrar con Face ID'}
            </button>
            <p className="access-or">o con tu frase</p>
          </>
        )}
        <form
          onSubmit={(event) => {
            void onSubmit(event);
          }}
        >
          <PassphraseInput
            label="Frase"
            name="passphrase"
            inputRef={phraseRef}
            disabled={disabled}
            autoFocus={!faceIdEnabled}
          />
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
          <button
            type="submit"
            className={faceIdEnabled ? 'access-submit secondary' : 'access-submit'}
            disabled={disabled}
          >
            {busy === 'phrase' ? (migrating ? 'Actualizando la seguridad…' : 'Desbloqueando…') : 'Desbloquear'}
          </button>
        </form>
      </section>
      <nav className="access-links" aria-label="Otras opciones">
        <button type="button" className="link-button" disabled={disabled} onClick={flow.open}>
          Restaurar un backup
        </button>
        <button type="button" className="link-button" disabled={disabled} onClick={flow.openView}>
          Ver un backup
        </button>
        <ViewingClosedNotice />
      </nav>
    </main>
  );
}
