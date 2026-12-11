import { useEffect, useId, useState } from 'react';
import type { Ref, SyntheticEvent } from 'react';

interface Props {
  readonly label: string;
  readonly name: string;
  readonly inputRef: Ref<HTMLInputElement>;
  readonly disabled: boolean;
  readonly autoFocus?: boolean;
  /** Para contar el largo: el que lo use guarda solo el número, nunca la frase. */
  readonly onInput?: (event: SyntheticEvent<HTMLInputElement>) => void;
  /** id del texto de ayuda que describe el campo (aria-describedby). */
  readonly describedBy?: string;
}

/**
 * Input no controlado: la frase no pasa por el estado de React.
 * El ojo muestra u oculta lo escrito; arranca oculto en cada montaje y se vuelve a
 * ocultar cuando la app pasa a segundo plano (así no queda en el selector de apps).
 */
export function PassphraseInput({
  label,
  name,
  inputRef,
  disabled,
  autoFocus = false,
  onInput,
  describedBy,
}: Props) {
  const id = useId();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === 'hidden') setVisible(false);
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="passphrase-row">
        <input
          id={id}
          ref={inputRef}
          name={name}
          className="passphrase-input"
          type={visible ? 'text' : 'password'}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={disabled}
          aria-describedby={describedBy}
          onInput={onInput}
        />
        <button
          type="button"
          className="eye-button"
          aria-label="Mostrar la frase"
          aria-pressed={visible}
          aria-controls={id}
          disabled={disabled}
          onMouseDown={(event) => {
            // En escritorio, que el campo no pierda el foco al tocar el ojo.
            event.preventDefault();
          }}
          onClick={() => {
            setVisible((v) => !v);
          }}
        >
          <EyeIcon open={!visible} />
        </button>
      </div>
    </div>
  );
}

// Formas de `eye` y `eye-off` de Lucide v1.75.0 (licencia ISC, ver ./lucide-LICENSE.txt).
// Van acá y no en icons.tsx para no chocar con los íconos que agrega R1.
function EyeIcon({ open }: { readonly open: boolean }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {open ? (
        <>
          <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
          <circle cx="12" cy="12" r="3" />
        </>
      ) : (
        <>
          <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
          <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
          <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
          <path d="m2 2 20 20" />
        </>
      )}
    </svg>
  );
}
