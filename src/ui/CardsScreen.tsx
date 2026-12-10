import { useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { orderCards } from '../app';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  chargesInPeriod,
  closingOf,
  dueOf,
  formatDayLabel,
  formatMoney,
  formatMonthLabel,
  pendingAfter,
  shiftMonth,
  statementFor,
  statementTotals,
  todayIn,
} from '../domain';
import type { Card, Category, Transaction, YearMonth } from '../domain';
import { cardErrorMessage } from './error-messages';

interface GuardError {
  /** Id de la tarjeta, `'new'` para el alta o `${cardId}:${period}` para la corrección de un resumen. */
  readonly target: string;
  readonly message: string;
}

interface Guard {
  readonly busy: boolean;
  readonly error: GuardError | null;
  readonly run: (target: string, action: () => Promise<unknown>) => Promise<boolean>;
  /** Limpia el error solo si es de ese `target`. */
  readonly clearError: (target: string) => void;
}

function ErrorLine({ guard, target }: { readonly guard: Guard; readonly target: string }) {
  if (guard.error?.target !== target) return null;
  return (
    <p className="error" role="alert">
      {guard.error.message}
    </p>
  );
}

interface CardsScreenProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly onBack: () => void;
}

/** Un día de 1 o 2 dígitos; cualquier otra cosa da NaN y el dominio responde `invalid-day`. */
function parseDayText(text: string): number {
  return /^[0-9]{1,2}$/.test(text.trim()) ? parseInt(text.trim(), 10) : Number.NaN;
}

/** Una sola escritura a la vez para toda la pantalla: guardia síncrona (`useRef`) más `busy` para la UI. */
function useGuardedRun(): Guard {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<GuardError | null>(null);
  const runningRef = useRef(false);

  async function run(target: string, action: () => Promise<unknown>): Promise<boolean> {
    if (runningRef.current) return false;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError({ target, message: cardErrorMessage(e) });
      return false;
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }

  function clearError(target: string): void {
    setError((current) => (current?.target === target ? null : current));
  }

  return { busy, error, run, clearError };
}

interface StatementBlockProps {
  readonly title: string;
  readonly card: Card;
  readonly period: YearMonth;
  readonly transactions: readonly Transaction[];
  readonly categories: readonly Category[];
  readonly store: VaultStore;
  readonly guard: Guard;
}

function StatementBlock({ title, card, period, transactions, categories, store, guard }: StatementBlockProps) {
  const { busy, run, clearError } = guard;
  const target = `${card.id}:${period}`;
  const [editing, setEditing] = useState(false);
  const [closingText, setClosingText] = useState('');
  const [dueText, setDueText] = useState('');
  const [showDetail, setShowDetail] = useState(false);

  const closing = closingOf(card, period);
  const due = dueOf(card, period);
  const corrected = card.overrides.some((item) => item.period === period);
  const totals = useMemo(() => {
    try {
      return statementTotals(card, transactions, period);
    } catch {
      return null; // desborde: se muestra "Total no disponible"
    }
  }, [card, transactions, period]);

  const charges = useMemo(() => {
    if (!showDetail) return [];
    return chargesInPeriod([card], transactions, period).sort((a, b) =>
      a.transaction.date === b.transaction.date
        ? a.transaction.id.localeCompare(b.transaction.id) || a.number - b.number
        : a.transaction.date < b.transaction.date
          ? -1
          : 1,
    );
  }, [showDetail, card, transactions, period]);
  const categoryById = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );

  function startEditing(): void {
    setClosingText(closing ?? '');
    setDueText(due ?? '');
    setEditing(true);
  }

  async function save(): Promise<void> {
    const ok = await run(target, () => store.setStatementDates(card.id, period, closingText, dueText));
    if (ok) setEditing(false);
  }

  async function clear(): Promise<void> {
    const ok = await run(target, () => store.clearStatementDates(card.id, period));
    if (ok) setEditing(false);
  }

  return (
    <div className="statement">
      <h3>
        {title}: {formatMonthLabel(period)}
      </h3>
      <p className="hint">
        Cierra {closing === null ? '—' : formatDayLabel(closing)} · vence {due === null ? '—' : formatDayLabel(due)}
        {corrected ? ' · corregido' : ''}
      </p>
      {totals === null ? (
        <p>Total no disponible</p>
      ) : (
        <>
          <p>{formatMoney({ amountMinor: totals.ARS, currency: 'ARS' })}</p>
          {totals.USD !== 0 && <p>{formatMoney({ amountMinor: totals.USD, currency: 'USD' })}</p>}
        </>
      )}
      <div className="card-actions">
        <button
          type="button"
          className="secondary"
          aria-expanded={showDetail}
          onClick={() => { setShowDetail((current) => !current); }}
        >
          {showDetail ? 'Ocultar detalle' : 'Ver detalle'}
        </button>
      </div>
      {showDetail && (
        <div className="statement-detail">
          {charges.length === 0 ? (
            <p className="hint">Sin cargos en este resumen.</p>
          ) : (
            <ul>
              {charges.map((charge) => {
                const tx = charge.transaction;
                const category = categoryById.get(tx.categoryId);
                return (
                  <li key={`${tx.id}:${String(charge.number)}`}>
                    <span className="charge-main">
                      <span>{category === undefined ? '❔ Categoría desconocida' : `${category.icon} ${category.name}`}</span>
                      <span className="hint">
                        {formatDayLabel(tx.date)}
                        {charge.count > 1 ? ` · cuota ${String(charge.number)}/${String(charge.count)}` : ''}
                      </span>
                    </span>
                    <span>{formatMoney({ amountMinor: charge.amountMinor, currency: tx.currency })}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      <ErrorLine guard={guard} target={target} />
      {editing ? (
        <div className="card-edit">
          <label className="field">
            Cierre
            <input
              type="date"
              aria-label="Fecha de cierre"
              value={closingText}
              onChange={(event) => { clearError(target); setClosingText(event.target.value); }}
            />
          </label>
          <label className="field">
            Vencimiento
            <input
              type="date"
              aria-label="Fecha de vencimiento"
              value={dueText}
              onChange={(event) => { clearError(target); setDueText(event.target.value); }}
            />
          </label>
          <div className="card-actions">
            <button type="button" disabled={busy} onClick={() => void save()}>
              Guardar
            </button>
            {corrected && (
              <button type="button" className="secondary" disabled={busy} onClick={() => void clear()}>
                Quitar corrección
              </button>
            )}
            <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(false); }}>
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="card-actions">
          <button type="button" className="secondary" onClick={startEditing}>
            Corregir fechas
          </button>
        </div>
      )}
    </div>
  );
}

interface CardPanelProps {
  readonly card: Card;
  readonly transactions: readonly Transaction[];
  readonly categories: readonly Category[];
  readonly store: VaultStore;
  readonly guard: Guard;
}

function CardPanel({ card, transactions, categories, store, guard }: CardPanelProps) {
  const { busy, run, clearError } = guard;
  const [editing, setEditing] = useState(false);
  const [nameText, setNameText] = useState('');
  const [closingDayText, setClosingDayText] = useState('');
  const [dueDayText, setDueDayText] = useState('');
  const [confirming, setConfirming] = useState<'archive' | 'delete' | null>(null);

  const open = statementFor(card, todayIn(new Date()));
  const next = open === null ? null : shiftMonth(open, 1);
  const lastClosed = open === null ? null : shiftMonth(open, -1);
  const pending = useMemo(() => {
    if (open === null) return null;
    try {
      return pendingAfter(card, transactions, open);
    } catch {
      return null; // desborde: no se muestra la línea
    }
  }, [card, transactions, open]);
  const daysChanged =
    parseDayText(closingDayText) !== card.closingDay || parseDayText(dueDayText) !== card.dueDay;

  function startEditing(): void {
    setNameText(card.name);
    setClosingDayText(String(card.closingDay));
    setDueDayText(String(card.dueDay));
    setEditing(true);
  }

  async function save(): Promise<void> {
    const ok = await run(card.id, async () => {
      if (nameText !== card.name) await store.renameCard(card.id, nameText);
      if (daysChanged) {
        await store.setCardDays(
          card.id,
          { closingDay: parseDayText(closingDayText), dueDay: parseDayText(dueDayText) },
          new Date(),
        );
      }
    });
    if (ok) setEditing(false);
  }

  async function confirm(action: 'archive' | 'delete'): Promise<void> {
    await run(card.id, () => (action === 'archive' ? store.archiveCard(card.id) : store.deleteCard(card.id)));
    setConfirming(null);
  }

  return (
    <section className="card-panel">
      <h2>
        <span aria-hidden="true">💳</span> {card.name}
      </h2>
      <p className="hint">
        cierra ~día {String(card.closingDay)} · vence ~día {String(card.dueDay)}
      </p>

      {open === null ? (
        <p className="hint">Sin resumen abierto.</p>
      ) : (
        <StatementBlock
          title="Resumen actual"
          card={card}
          period={open}
          transactions={transactions}
          categories={categories}
          store={store}
          guard={guard}
        />
      )}
      {next !== null && (
        <StatementBlock
          title="Siguiente"
          card={card}
          period={next}
          transactions={transactions}
          categories={categories}
          store={store}
          guard={guard}
        />
      )}
      {lastClosed !== null && (
        <StatementBlock
          title="Último cerrado"
          card={card}
          period={lastClosed}
          transactions={transactions}
          categories={categories}
          store={store}
          guard={guard}
        />
      )}

      {pending !== null && (pending.ARS !== 0 || pending.USD !== 0) && (
        <>
        <p>
          En resúmenes siguientes:{' '}
          {[
            pending.ARS !== 0 ? formatMoney({ amountMinor: pending.ARS, currency: 'ARS' }) : null,
            pending.USD !== 0 ? formatMoney({ amountMinor: pending.USD, currency: 'USD' }) : null,
          ]
            .filter((text) => text !== null)
            .join(' · ')}
        </p>
        <p className="hint">Cuotas restantes y compras posteriores al cierre.</p>
        </>
      )}

      <ErrorLine guard={guard} target={card.id} />

      {editing ? (
        <div className="card-edit">
          <input
            type="text"
            aria-label="Nombre de la tarjeta"
            autoComplete="off"
            value={nameText}
            onChange={(event) => { clearError(card.id); setNameText(event.target.value); }}
          />
          <div className="field-row">
            <input
              type="text"
              inputMode="numeric"
              aria-label="Día de cierre"
              autoComplete="off"
              value={closingDayText}
              onChange={(event) => { clearError(card.id); setClosingDayText(event.target.value); }}
            />
            <input
              type="text"
              inputMode="numeric"
              aria-label="Día de vencimiento"
              autoComplete="off"
              value={dueDayText}
              onChange={(event) => { clearError(card.id); setDueDayText(event.target.value); }}
            />
          </div>
          {daysChanged && <p className="hint">Los resúmenes ya cerrados conservan sus fechas.</p>}
          <div className="card-actions">
            <button type="button" disabled={busy} onClick={() => void save()}>
              Guardar
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(false); }}>
              Cancelar
            </button>
          </div>
        </div>
      ) : confirming !== null ? (
        <div className="card-actions">
          <span>{confirming === 'archive' ? '¿Archivar?' : '¿Borrar?'}</span>
          <button type="button" disabled={busy} onClick={() => void confirm(confirming)}>
            Sí
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirming(null); }}>
            No
          </button>
        </div>
      ) : (
        <div className="card-actions">
          <button type="button" className="secondary" onClick={startEditing}>
            Editar
          </button>
          <button type="button" className="secondary" onClick={() => { setConfirming('archive'); }}>
            Archivar
          </button>
          <button type="button" className="secondary" onClick={() => { setConfirming('delete'); }}>
            Borrar
          </button>
        </div>
      )}
    </section>
  );
}

function NewCardForm({ store, guard }: { readonly store: VaultStore; readonly guard: Guard }) {
  const { busy, run, clearError } = guard;
  const [name, setName] = useState('');
  const [closingDay, setClosingDay] = useState('');
  const [dueDay, setDueDay] = useState('');

  async function submit(event: SyntheticEvent): Promise<void> {
    event.preventDefault();
    const ok = await run('new', () =>
      store.createCard({ name, closingDay: parseDayText(closingDay), dueDay: parseDayText(dueDay) }),
    );
    if (ok) {
      setName('');
      setClosingDay('');
      setDueDay('');
    }
  }

  return (
    <form className="card-new" onSubmit={(event) => void submit(event)}>
      <h2>Nueva tarjeta</h2>
      <input
        type="text"
        placeholder="Nombre"
        aria-label="Nombre de la tarjeta nueva"
        autoComplete="off"
        value={name}
        onChange={(event) => { clearError('new'); setName(event.target.value); }}
      />
      <div className="field-row">
        <input
          type="text"
          inputMode="numeric"
          placeholder="Día de cierre"
          aria-label="Día de cierre de la tarjeta nueva"
          autoComplete="off"
          value={closingDay}
          onChange={(event) => { clearError('new'); setClosingDay(event.target.value); }}
        />
        <input
          type="text"
          inputMode="numeric"
          placeholder="Día de vencimiento"
          aria-label="Día de vencimiento de la tarjeta nueva"
          autoComplete="off"
          value={dueDay}
          onChange={(event) => { clearError('new'); setDueDay(event.target.value); }}
        />
      </div>
      <ErrorLine guard={guard} target="new" />
      <button type="submit" disabled={busy}>
        Agregar tarjeta
      </button>
    </form>
  );
}

export function CardsScreen({ snapshot, store, onBack }: CardsScreenProps) {
  const guard = useGuardedRun();
  const cards = useMemo(() => orderCards(snapshot.cards), [snapshot.cards]);

  return (
    <main className="cards-screen">
      <header className="home-header">
        <button
          type="button"
          className="secondary"
          onClick={() => {
            onBack();
          }}
        >
          ‹ Volver
        </button>
        <h1>Tarjetas</h1>
      </header>
      {cards.length === 0 && <p className="hint">Todavía no cargaste ninguna tarjeta.</p>}
      {cards.map((card) => (
        <CardPanel
          key={card.id}
          card={card}
          transactions={snapshot.transactions}
          categories={snapshot.categories}
          store={store}
          guard={guard}
        />
      ))}
      <NewCardForm store={store} guard={guard} />
    </main>
  );
}
