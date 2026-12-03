import type { Ref } from 'react';

interface Props {
  readonly label: string;
  readonly name: string;
  readonly inputRef: Ref<HTMLInputElement>;
  readonly disabled: boolean;
  readonly autoFocus?: boolean;
}

/** Input no controlado: la frase no pasa por el estado de React. */
export function PassphraseInput({ label, name, inputRef, disabled, autoFocus = false }: Props) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        ref={inputRef}
        name={name}
        type="password"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        autoFocus={autoFocus}
        disabled={disabled}
      />
    </label>
  );
}
