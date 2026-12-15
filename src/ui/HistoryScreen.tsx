import { useMemo, useRef, useState } from 'react';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  createSearch,
  filterTransactions,
  formatMonthLabel,
  isFilterActive,
  monthOf,
  paidPeriodsOf,
  searchHistory,
  sourceKeyOf,
  todayIn,
} from '../domain';
import type { CategoryKind, HistoryFilter, SearchResult, SourceKey, Transaction, YearMonth } from '../domain';
import { Icon } from './icons';
import { DayBlock, MonthList, useLookups, useRowDelete } from './MonthList';
import { QuickEntry } from './QuickEntry';

/** Cuántos resultados de búsqueda se muestran como máximo. */
const SEARCH_LIMIT = 200;

interface HistoryScreenProps {
  readonly snapshot: VaultSnapshot;
  /** `null` en modo consulta (F8b): sin editor, sin Editar y sin Borrar. */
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

export function HistoryScreen({ snapshot, store, initialMonth }: HistoryScreenProps) {
  const [month, setMonth] = useState<YearMonth>(() => initialMonth ?? monthOf(todayIn(new Date())));
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [sourceKey, setSourceKey] = useState<SourceKey | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const scrollRef = useRef(0);
  const lookups = useLookups(snapshot);
  const deleting = useRowDelete(store);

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
  // Se estaba editando y el movimiento ya no está (por ejemplo, después de un restore).
  const lost = editingId !== null && editing === null;
  // En modo consulta no hay editor ni borrado: las filas van sin botones.
  const rowDelete = store === null ? null : deleting;
  const onEdit = store === null ? null : openEditor;

  function touch(): void {
    setStatus(null);
    deleting.reset();
    if (lost) setEditingId(null);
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
    const y = scrollRef.current;
    requestAnimationFrame(() => {
      window.scrollTo(0, y);
    });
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

  if (editing !== null && store !== null) {
    const paid = paidPeriodsOf(editing, snapshot.cards, snapshot.cardPayments);
    return (
      <main className="history-screen">
        <header className="home-header">
          <button
            type="button"
            className="secondary"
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
      </main>
    );
  }

  const active = search !== null || isFilterActive(filter);

  return (
    <main className="history-screen">
      <h1 className="visually-hidden">Historial</h1>
      <div className="history-filters" role="search">
        <input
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
        {active && (
          <button type="button" className="secondary" onClick={clearAll}>
            Limpiar
          </button>
        )}
      </div>

      <p className="status" aria-live="polite">
        {lost ? 'Ese movimiento ya no existe.' : status}
      </p>
      {deleting.error !== null && (
        <p className="error" role="alert">
          {deleting.error}
        </p>
      )}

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
          lookups={lookups}
          deleting={rowDelete}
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
                <DayBlock
                  key={day.date}
                  date={day.date}
                  rows={day.rows}
                  inSearch
                  lookups={lookups}
                  deleting={rowDelete}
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
