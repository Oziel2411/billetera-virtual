import { useEffect, useRef, useState } from 'react';
import type { VaultStore } from '../app';
import type { Category, CategoryKind } from '../domain';
import { categoryErrorMessage } from './error-messages';

/** Si no se elige un emoji. */
export const DEFAULT_CATEGORY_ICON = '🏷️';
/** El valor de la opción "Nueva categoría…": ningún id tiene espacios. */
const NEW_OPTION = 'nueva categoría';

interface CategorySelectProps {
  readonly label: string;
  /** El id elegido, o vacío. */
  readonly value: string;
  readonly categories: readonly Category[];
  readonly kind: CategoryKind;
  readonly store: VaultStore;
  readonly disabled: boolean;
  /** La fila ya tiene otra decisión ("Ya lo cargué", "Ignorar"…): el formulario se cierra y no la pisa. */
  readonly decided: boolean;
  /** El id elegido (o el de la categoría recién creada); vacío si se deja sin categoría. */
  readonly onChange: (categoryId: string) => void;
}

/** El selector de categoría de los importadores, con "Nueva categoría…" (R5): se crea y queda elegida ahí. */
export function CategorySelect({ label, value, categories, kind, store, disabled, decided, onChange }: CategorySelectProps) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  /** La categoría que tenía la fila antes de abrir "Nueva categoría…": vuelve al cancelar. */
  const previousRef = useRef('');
  const decidedRef = useRef(decided);
  useEffect(() => {
    decidedRef.current = decided;
  }, [decided]);

  function close(): void {
    setCreating(false);
    setName('');
    setIcon('');
    setError(null);
  }

  if (creating && decided && !busy) close();

  function cancel(): void {
    close();
    if (previousRef.current !== '') onChange(previousRef.current);
  }

  async function create(): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const created = await store.createCategory({ name, icon: icon.trim() === '' ? DEFAULT_CATEGORY_ICON : icon, kind });
      if (!decidedRef.current) onChange(created.id);
      close();
    } catch (e) {
      setError(categoryErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <select
        aria-label={label}
        value={creating ? NEW_OPTION : value}
        disabled={disabled || busy}
        onChange={(event) => {
          if (event.target.value === NEW_OPTION) {
            // Sin categoría mientras tanto: guardar ahora no la carga con la anterior.
            previousRef.current = value;
            setCreating(true);
            if (value !== '') onChange('');
            return;
          }
          close();
          onChange(event.target.value);
        }}
      >
        <option value="">Categoría…</option>
        {categories.map((category) => (
          <option key={category.id} value={category.id}>
            {category.icon} {category.name}
          </option>
        ))}
        <option value={NEW_OPTION}>➕ Nueva categoría…</option>
      </select>
      {creating && (
        <form
          className="new-category"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <label className="field">
            <span>Nombre</span>
            <input
              type="text"
              value={name}
              required
              autoComplete="off"
              placeholder="Ej.: Fútbol"
              disabled={busy}
              onChange={(event) => { setName(event.target.value); }}
            />
          </label>
          <label className="field">
            <span>Emoji (opcional)</span>
            <input
              type="text"
              value={icon}
              maxLength={16}
              autoComplete="off"
              placeholder="Ej.: ⚽"
              disabled={busy}
              onChange={(event) => { setIcon(event.target.value); }}
            />
          </label>
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="card-actions">
            <button type="submit" disabled={busy || disabled}>
              Crear y elegir
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={cancel}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </>
  );
}
