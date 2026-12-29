import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  createSearch,
  filterTransactions,
  formatMonthLabel,
  monthOf,
  paidPeriodsOf,
  searchHistory,
  sourceKeyOf,
  todayIn,
} from '../domain';
import type { CategoryKind, HistoryFilter, SearchResult, SourceKey, Transaction, YearMonth } from '../domain';
import { transactionErrorMessage } from './error-messages';
import { deletedMessage, deleteQuestion, filterSummary } from './history-text';
import { Icon } from './icons';
import { categoryName, DayBlock, MonthList, useLookups } from './MonthList';
import { QuickEntry } from './QuickEntry';

/** Cuántos resultados de búsqueda se muestran como máximo. */
const SEARCH_LIMIT = 200;

/** "Sí" ignora los toques este rato: al enfocar "No" la página puede bajar y dejar "Sí" bajo el dedo. */
const CONFIRM_GUARD_MS = 500;

interface HistoryScreenProps {
  readonly snapshot: VaultSnapshot;
  /** `null` en modo consulta (F8b): las filas no abren el editor, así que tampoco se borra. */
  readonly store: VaultStore | null;
  /** El mes en que abre. Por defecto, el de hoy; en la consulta, el del backup (F8b, decisión 6). */
  readonly initialMonth?: YearMonth;
}

interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
}

const KIND_LABELS: Record<CategoryKind, string> = { expense: 'Gastos', income: 'Ingresos' };

function byLabel<T extends string>(a: Option<T>, b: Option<T>): number {
  return a.label.localeCompare(b.label, 'es');
}

function archivedLabel(name: string, archived: boolean): string {
  return archived ? `${name} (archivada)` : name;
}

/** "diciembre 2026" o "diciembre 2026 y enero 2027". */
function joinMonths(periods: readonly YearMonth[]): string {
  const labels = periods.map(formatMonthLabel);
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} y ${labels[labels.length - 1] ?? ''}`;
}

/** El borrado en dos pasos del movimiento que se está editando, con la guardia contra el doble toque. */
function useTransactionDelete(store: VaultStore | null) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deletingRef = useRef(false);

  async function remove(id: string, onDeleted: () => void): Promise<void> {
    if (store === null || deletingRef.current) return;
    deletingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await store.deleteTransaction(id);
      // Sin esperas en el medio: cerrar el editor y sacar `busy` caen en el mismo render.
      onDeleted();
    } catch (e) {
      setError(transactionErrorMessage(e, 'delete'));
    } finally {
      setConfirming(false);
      deletingRef.current = false;
      setBusy(false);
    }
  }

  return {
    confirming,
    busy,
    error,
    ask: () => {
      setConfirming(true);
      setError(null);
    },
    cancel: () => {
      setConfirming(false);
    },
    reset: () => {
      setConfirming(false);
      setError(null);
    },
    remove,
  };
}

interface DeleteZoneProps {
  readonly transaction: Transaction;
  readonly deleting: ReturnType<typeof useTransactionDelete>;
  readonly onDeleted: () => void;
}

/** Borrar, debajo del editor. La pregunta ocupa el lugar del botón: un doble toque no cae sobre "Sí". */
function DeleteZone({ transaction, deleting, onDeleted }: DeleteZoneProps) {
  const askRef = useRef<HTMLButtonElement>(null);
  const noRef = useRef<HTMLButtonElement>(null);
  const askedAt = useRef(0);

  // Si falla, "Sí" ya se desmontó y el foco caería al body.
  useEffect(() => {
    if (deleting.error !== null) askRef.current?.focus();
  }, [deleting.error]);

  // El foco sigue a los botones: para lectores de pantalla y para que entren en pantalla.
  function ask(): void {
    askedAt.current = performance.now();
    flushSync(deleting.ask);
    noRef.current?.focus();
  }

  function cancel(): void {
    flushSync(deleting.cancel);
    askRef.current?.focus();
  }

  return (
    <div className="delete-zone">
      {deleting.confirming ? (
        <div className="delete-confirm" role="group" aria-label="Confirmar el borrado">
          <p className="delete-question">{deleteQuestion(transaction)}</p>
          <div className="delete-actions">
            <button ref={noRef} type="button" className="secondary" disabled={deleting.busy} onClick={cancel}>
              No
            </button>
            <button
              type="button"
              className="secondary danger"
              disabled={deleting.busy}
              onClick={() => {
                if (performance.now() - askedAt.current < CONFIRM_GUARD_MS) return;
                void deleting.remove(transaction.id, onDeleted);
              }}
            >
              Sí
            </button>
          </div>
        </div>
      ) : (
        <button ref={askRef} type="button" className="secondary danger" onClick={ask}>
          Borrar movimiento
        </button>
      )}
      {deleting.error !== null && (
        <p className="error" role="alert">
          {deleting.error}
        </p>
      )}
    </div>
  );
}

export function HistoryScreen({ snapshot, store, initialMonth }: HistoryScreenProps) {
  const [month, setMonth] = useState<YearMonth>(() => initialMonth ?? monthOf(todayIn(new Date())));
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [sourceKey, setSourceKey] = useState<SourceKey | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // Acá y no en la vista de lista: así sobrevive a abrir y cerrar el editor.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<number | null>(null);
  const lookups = useLookups(snapshot);
  const deleting = useTransactionDelete(store);

  // Lo archivado entra en los filtros solo si tiene movimientos.
  const used = useMemo(() => {
    const categories = new Set<string>();
    const sources = new Set<string>();
    for (const tx of snapshot.transactions) {
      categories.add(tx.categoryId);
      sources.add(sourceKeyOf(tx.source));
    }
    return { categories, sources };
  }, [snapshot.transactions]);

  const categoryGroups = useMemo(
    () =>
      (['expense', 'income'] as const).map((kind) => ({
        kind,
        options: snapshot.categories
          .filter((category) => category.kind === kind && (!category.archived || used.categories.has(category.id)))
          .map((category): Option<string> => ({
            value: category.id,
            label: archivedLabel(category.name, category.archived),
          }))
          .sort(byLabel),
      })),
    [snapshot.categories, used],
  );

  const accountOptions = useMemo(
    () =>
      snapshot.accounts
        .map((account) => ({ account, key: sourceKeyOf({ kind: 'account', accountId: account.id }) }))
        .filter(({ account, key }) => !account.archived || used.sources.has(key))
        .map(({ account, key }): Option<SourceKey> => ({
          value: key,
          label: archivedLabel(account.name, account.archived),
        }))
        .sort(byLabel),
    [snapshot.accounts, used],
  );
  const cardOptions = useMemo(
    () =>
      snapshot.cards
        .map((card) => ({ card, key: sourceKeyOf({ kind: 'card', cardId: card.id, installments: 1 }) }))
        .filter(({ card, key }) => !card.archived || used.sources.has(key))
        .map(({ card, key }): Option<SourceKey> => ({
          value: key,
          label: archivedLabel(card.name, card.archived),
        }))
        .sort(byLabel),
    [snapshot.cards, used],
  );

  const filter = useMemo((): HistoryFilter => ({ categoryId, source: sourceKey }), [categoryId, sourceKey]);
  const filtered = useMemo(() => filterTransactions(snapshot.transactions, filter), [snapshot.transactions, filter]);
  const search = useMemo(() => createSearch(query), [query]);
  const results = useMemo(
    (): SearchResult | null => (search === null ? null : searchHistory(filtered, snapshot.cards, search, SEARCH_LIMIT)),
    [search, filtered, snapshot.cards],
  );

  const filterLabel = useMemo((): string | null => {
    const parts: string[] = [];
    if (categoryId !== null) parts.push(lookups.categoryById.get(categoryId)?.name ?? 'Categoría desconocida');
    if (sourceKey !== null) {
      const option = [...accountOptions, ...cardOptions].find((candidate) => candidate.value === sourceKey);
      parts.push(option?.label ?? 'Medio desconocido');
    }
    return parts.length === 0 ? null : parts.join(' · ');
  }, [categoryId, sourceKey, lookups, accountOptions, cardOptions]);

  const editing: Transaction | null =
    editingId === null ? null : (snapshot.transactions.find((tx) => tx.id === editingId) ?? null);
  // Se estaba editando y el movimiento ya no está (por ejemplo, después de un restore). Al borrar, sale
  // del snapshot antes de que se cierre el editor: sin mirar `busy`, el aviso se anunciaría igual.
  const lost = editingId !== null && editing === null && !deleting.busy;
  const today = todayIn(new Date());
  // En modo consulta no hay editor: las filas no se tocan.
  const onEdit = store === null ? null : openEditor;

  // Al cerrar el editor, el scroll vuelve recién con la lista en el DOM: después de un `await`, React puede
  // dibujarla más tarde que el próximo frame y el scroll se recortaría contra el alto del editor.
  useLayoutEffect(() => {
    if (editingId !== null || scrollRef.current === null) return;
    window.scrollTo(0, scrollRef.current);
    scrollRef.current = null;
  }, [editingId]);

  function touch(): void {
    setStatus(null);
    if (lost) {
      // Escribiendo o filtrando no tiene que saltar el scroll.
      scrollRef.current = null;
      setEditingId(null);
    }
  }

  function openEditor(tx: Transaction): void {
    deleting.reset();
    setStatus(null);
    scrollRef.current = window.scrollY;
    setEditingId(tx.id);
    window.scrollTo(0, 0);
  }

  function closeEditor(message: string | null): void {
    setEditingId(null);
    setStatus(message);
  }

  function chooseSource(value: string): void {
    touch();
    const option = [...accountOptions, ...cardOptions].find((candidate) => candidate.value === value);
    setSourceKey(option?.value ?? null);
  }

  function clearAll(): void {
    touch();
    setQuery('');
    setCategoryId(null);
    setSourceKey(null);
  }

  function toggleFilters(): void {
    if (filtersOpen) {
      setFiltersOpen(false);
      return;
    }
    // iOS solo abre el teclado si `focus()` corre dentro del toque. Sin `autoFocus` ni efecto: al volver
    // del editor con el panel abierto, robaría el foco y abriría el teclado.
    flushSync(() => {
      setFiltersOpen(true);
    });
    searchRef.current?.focus();
  }

  if (editing !== null && store !== null) {
    const paid = paidPeriodsOf(editing, snapshot.cards, snapshot.cardPayments);
    return (
      <main className="history-screen movement-editor">
        <header className="home-header">
          <button
            type="button"
            className="secondary"
            disabled={deleting.busy}
            onClick={() => {
              closeEditor(null);
            }}
          >
            <Icon name="chevron-left" /> Cancelar
          </button>
          <h1>Editar movimiento</h1>
        </header>
        {paid.length > 0 && (
          <p className="warning" role="note">
            {paid.length === 1
              ? `Esta compra suma en un resumen con pagos (${joinMonths(paid)}). Si la cambiás, cambia el saldo de ese resumen.`
              : `Esta compra suma en resúmenes con pagos (${joinMonths(paid)}). Si la cambiás, cambia el saldo de esos resúmenes.`}
          </p>
        )}
        <QuickEntry
          key={editing.id}
          snapshot={snapshot}
          store={store}
          mode={{
            kind: 'edit',
            transaction: editing,
            onSaved: (message) => {
              closeEditor(message);
            },
          }}
        />
        <DeleteZone
          transaction={editing}
          deleting={deleting}
          onDeleted={() => {
            closeEditor(deletedMessage(editing, categoryName(lookups, editing.categoryId)));
          }}
        />
      </main>
    );
  }

  const summary = filterSummary(query, filterLabel);

  return (
    <main className="history-screen">
      <h1 className="visually-hidden">Movimientos</h1>
      <div className="history-filters" role="search">
        <div className="filter-bar">
          <button
            type="button"
            className="filter-toggle"
            aria-expanded={filtersOpen}
            aria-controls="history-filter-panel"
            onClick={toggleFilters}
          >
            {summary !== null && <span className="visually-hidden">Buscar o filtrar: </span>}
            <span className={summary === null ? 'filter-text' : 'filter-text active'}>
              {summary ?? 'Buscar o filtrar'}
            </span>
            <Icon name="search" />
          </button>
          {summary !== null && (
            <button type="button" className="secondary" onClick={clearAll}>
              Limpiar
            </button>
          )}
        </div>
        {/* Con `hidden` y no con un render condicional: el input no se desmonta. */}
        <div id="history-filter-panel" className="filter-panel" hidden={!filtersOpen}>
          <input
            ref={searchRef}
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Buscar por nota o monto"
            aria-label="Buscar por nota o monto"
            value={query}
            onChange={(event) => {
              touch();
              setQuery(event.target.value);
            }}
          />
          <div className="filter-selects">
            <label className="field">
              <span className="hint">Categoría</span>
              <select
                value={categoryId ?? ''}
                onChange={(event) => {
                  touch();
                  setCategoryId(event.target.value === '' ? null : event.target.value);
                }}
              >
                <option value="">Todas</option>
                {categoryGroups.map(
                  (group) =>
                    group.options.length > 0 && (
                      <optgroup key={group.kind} label={KIND_LABELS[group.kind]}>
                        {group.options.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </optgroup>
                    ),
                )}
              </select>
            </label>
            <label className="field">
              <span className="hint">Medio de pago</span>
              <select
                value={sourceKey ?? ''}
                onChange={(event) => {
                  chooseSource(event.target.value);
                }}
              >
                <option value="">Todos</option>
                {accountOptions.length > 0 && (
                  <optgroup label="Cuentas">
                    {accountOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {cardOptions.length > 0 && (
                  <optgroup label="Tarjetas">
                    {cardOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          </div>
        </div>
      </div>

      <p className="status" aria-live="polite">
        {lost ? 'Ese movimiento ya no existe.' : status}
      </p>

      {results === null ? (
        <MonthList
          snapshot={snapshot}
          month={month}
          onMonthChange={(target) => {
            touch();
            setMonth(target);
          }}
          transactions={filtered}
          filterLabel={filterLabel}
          today={today}
          lookups={lookups}
          onEdit={onEdit}
        />
      ) : (
        <section className="search-results" aria-label="Resultados de la búsqueda">
          <p className="hint">
            {results.total === 0
              ? 'No hay movimientos que coincidan.'
              : results.total === 1
                ? '1 resultado'
                : `${String(results.total)} resultados`}
            {filterLabel !== null && results.total > 0 ? ` · Filtrado: ${filterLabel}` : ''}
          </p>
          {results.total > results.shown && (
            <p className="hint">
              Mostrando los {String(results.shown)} más recientes de {String(results.total)}. Afiná la búsqueda.
            </p>
          )}
          {results.months.map((group) => (
            <div className="search-month" key={group.month}>
              <h2>{formatMonthLabel(group.month)}</h2>
              {group.days.map((day) => (
                // Sin `total`: las filas de la búsqueda traen `thisMonth` vacío y saldría mal.
                <DayBlock
                  key={day.date}
                  date={day.date}
                  today={today}
                  rows={day.rows}
                  inSearch
                  lookups={lookups}
                  onEdit={onEdit}
                />
              ))}
            </div>
          ))}
        </section>
      )}
    </main>
  );
}
