import { useId, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { passkeysSupported, useSession } from '../app';
import type { VaultSnapshot, VaultStore } from '../app';
import { MIN_PASSPHRASE_CODEPOINTS, normalizePassphrase, passphraseLength } from '../crypto';
import { CategorySettings } from './CategorySettings';
import { DueNoticeSettings } from './DueNoticeSettings';
import { faceIdSetupErrorMessage, passphraseChangeErrorMessage } from './error-messages';
import { PassphraseInput } from './PassphraseInput';
import { lengthStatusFromCount } from './passphrase-hint';

interface SettingsScreenProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
}

/** Ajustes (R2c §2.7, R2d §3 y F11): categorías, Face ID, avisos de vencimiento y cambiar la frase. */
export function SettingsScreen({ snapshot, store }: SettingsScreenProps) {
  return (
    <main className="settings-screen">
      <header className="home-header">
        <h1>Ajustes</h1>
      </header>
      <CategorySettings snapshot={snapshot} store={store} />
      <FaceIdSettings />
      <DueNoticeSettings snapshot={snapshot} store={store} />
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

/** Una acción de Face ID con la guardia de siempre. `run` se llama en el toque, sin esperar nada antes. */
function useGuardedAction() {
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = (run: () => Promise<void>, onDone?: () => void) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const attempt = run();
    setError(null);
    setBusy(true);
    attempt
      .then(() => {
        onDone?.();
      })
      .catch((e: unknown) => {
        setError(faceIdSetupErrorMessage(e));
      })
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };
  return { busy, error, setError, start };
}

function FaceIdSettings() {
  const { faceIdEnabled, faceIdStep, faceIdCreate, faceIdConfirm, faceIdActivate, faceIdCancel, disableFaceId } =
    useSession();
  const action = useGuardedAction();
  const phraseRef = useRef<HTMLInputElement>(null);
  const [confirmingDisable, setConfirmingDisable] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (!passkeysSupported()) {
    return (
      <section className="settings-card" aria-labelledby="settings-face-id">
        <h2 id="settings-face-id">Face ID</h2>
        <p className="hint">Este navegador no soporta passkeys, así que no se puede usar Face ID.</p>
      </section>
    );
  }

  const onActivate = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const phrase = phraseRef.current?.value ?? '';
    action.start(
      async () => {
        try {
          await faceIdActivate(phrase);
        } finally {
          if (phraseRef.current) phraseRef.current.value = '';
        }
      },
      () => {
        setNotice('Listo: Face ID está activado. La próxima vez podés entrar con Face ID.');
      },
    );
  };

  return (
    <section className="settings-card" aria-labelledby="settings-face-id">
      <h2 id="settings-face-id">Face ID</h2>
      {faceIdEnabled ? (
        <>
          <p>Face ID está activado en este iPhone. La frase sigue funcionando siempre.</p>
          {confirmingDisable ? (
            <div className="settings-actions">
              <button
                type="button"
                disabled={action.busy}
                onClick={() => {
                  action.start(disableFaceId, () => {
                    setConfirmingDisable(false);
                    setNotice('Listo: Face ID está desactivado. Para borrar la passkey «Billetera», andá a la app Contraseñas.');
                  });
                }}
              >
                Sí, desactivar
              </button>
              <button
                type="button"
                className="secondary"
                disabled={action.busy}
                onClick={() => {
                  setConfirmingDisable(false);
                }}
              >
                Cancelar
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="secondary"
              disabled={action.busy}
              onClick={() => {
                setNotice(null);
                setConfirmingDisable(true);
              }}
            >
              Desactivar Face ID
            </button>
          )}
        </>
      ) : (
        <>
          <p className="hint">
            Para entrar sin escribir la frase. Si Face ID falla, el iPhone ofrece tu código: con Face ID activado, la
            bóveda queda tan protegida como el código del teléfono. La frase sigue funcionando siempre.
          </p>
          <ol className="face-id-steps">
            <li aria-current={faceIdStep === 'idle' ? 'step' : undefined}>
              <button
                type="button"
                disabled={action.busy || faceIdStep !== 'idle'}
                onClick={() => {
                  setNotice(null);
                  action.start(faceIdCreate);
                }}
              >
                {faceIdStep === 'idle' ? '1. Crear la passkey' : '1. Passkey creada'}
              </button>
            </li>
            <li aria-current={faceIdStep === 'created' ? 'step' : undefined}>
              <button
                type="button"
                disabled={action.busy || faceIdStep !== 'created'}
                onClick={() => {
                  action.start(faceIdConfirm);
                }}
              >
                {faceIdStep === 'confirmed' ? '2. Face ID confirmado' : '2. Confirmar con Face ID'}
              </button>
            </li>
            <li aria-current={faceIdStep === 'confirmed' ? 'step' : undefined}>
              <form onSubmit={onActivate}>
                <PassphraseInput
                  label="3. Tu frase"
                  name="face-id-passphrase"
                  inputRef={phraseRef}
                  disabled={action.busy || faceIdStep !== 'confirmed'}
                />
                <button type="submit" disabled={action.busy || faceIdStep !== 'confirmed'}>
                  Activar Face ID
                </button>
              </form>
            </li>
          </ol>
          {faceIdStep !== 'idle' && (
            <button
              type="button"
              className="link-button"
              disabled={action.busy}
              onClick={() => {
                action.setError(null);
                faceIdCancel();
                setNotice('Activación cancelada. La passkey «Billetera» que se creó quedó en el iPhone: podés borrarla en la app Contraseñas.');
              }}
            >
              Cancelar la activación
            </button>
          )}
        </>
      )}
      {action.error !== null && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
      {notice !== null && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
