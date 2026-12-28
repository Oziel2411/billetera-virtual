import { useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { orderCategories } from '../app';
import type { VaultSnapshot, VaultStore } from '../app';
import type { CategoryKind } from '../domain';
import { DEFAULT_CATEGORY_ICON } from './CategorySelect';
import { categoryErrorMessage } from './error-messages';

interface CategorySettingsProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
}

/** Ajustes: crear categorías propias y cambiarles el nombre. */
export function CategorySettings({ snapshot, store }: CategorySettingsProps) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('');
  const [kind, setKind] = useState<CategoryKind>('expense');
  const [renamingId, setRenamingId] = useState('');
  const [newName, setNewName] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const groups = [
    { label: 'Gastos', categories: orderCategories(snapshot.categories, 'expense') },
    { label: 'Ingresos', categories: orderCategories(snapshot.categories, 'income') },
  ];

  async function run(task: () => Promise<string>): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      setStatus(await task());
    } catch (e) {
      setError(categoryErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function onCreate(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    void run(async () => {
      const created = await store.createCategory({ name, icon: icon.trim() === '' ? DEFAULT_CATEGORY_ICON : icon, kind });
      setName('');
      setIcon('');
      return `Listo: agregaste ${created.icon} ${created.name}.`;
    });
  }

  function onRename(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    void run(async () => {
      const renamed = await store.renameCategory(renamingId, newName);
      setRenamingId('');
      setNewName('');
      return `Listo: ahora se llama ${renamed.name}.`;
    });
  }

  return (
    <section className="settings-card category-settings" aria-labelledby="settings-categories">
      <h2 id="settings-categories">Categorías</h2>
      <p className="hint">Agregá las que te falten. Aparecen al cargar, al importar y en Presupuestos.</p>
      <form onSubmit={onCreate}>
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
        <label className="field">
          <span>Tipo</span>
          <select
            value={kind}
            disabled={busy}
            onChange={(event) => { setKind(event.target.value === 'income' ? 'income' : 'expense'); }}
          >
            <option value="expense">Gasto</option>
            <option value="income">Ingreso</option>
          </select>
        </label>
        <button type="submit" disabled={busy}>
          Agregar categoría
        </button>
      </form>
      <details className="card-options">
        <summary>Cambiar el nombre de una categoría</summary>
        <form onSubmit={onRename}>
          <label className="field">
            <span>Categoría</span>
            <select
              value={renamingId}
              required
              disabled={busy}
              onChange={(event) => {
                const id = event.target.value;
                setRenamingId(id);
                setNewName(snapshot.categories.find((category) => category.id === id)?.name ?? '');
              }}
            >
              <option value="">Elegí una</option>
              {groups.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.icon} {category.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Nombre nuevo</span>
            <input
              type="text"
              value={newName}
              required
              autoComplete="off"
              disabled={busy || renamingId === ''}
              onChange={(event) => { setNewName(event.target.value); }}
            />
          </label>
          <button type="submit" className="secondary" disabled={busy || renamingId === ''}>
            Guardar el nombre
          </button>
        </form>
      </details>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {status !== null && (
        <p className="success" role="status">
          {status}
        </p>
      )}
    </section>
  );
}
