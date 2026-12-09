import { useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import {
  buildTransactionInput,
  orderAccounts,
  orderCards,
  orderCategories,
  previewAmount,
  sourceForKind,
  suggestSource,
} from '../app';
import type { Draft, VaultSnapshot, VaultStore } from '../app';
import { formatDayLabel, formatMonthLabel, formatMoney, isLocalDate, statementFor, todayIn } from '../domain';
import type { CategoryKind, Currency, TransactionSource } from '../domain';
import { draftErrorMessage, transactionErrorMessage } from './error-messages';

interface QuickEntryProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
}

function sameSource(a: TransactionSource | null, b: TransactionSource): boolean {
  if (a === null) return false;
  if (a.kind === 'account' && b.kind === 'account') return a.accountId === b.accountId;
  if (a.kind === 'card' && b.kind === 'card') return a.cardId === b.cardId;
  return false;
}

export function QuickEntry({ snapshot, store }: QuickEntryProps) {
  const [draft, setDraft] = useState<Draft>(() => ({
    kind: 'expense',
    amountText: '',
    categoryId: null,
    source: suggestSource(snapshot.transactions, snapshot.accounts, snapshot.cards),
    currency: 'ARS',
    date: null,
    note: '',
  }));
  const [showDate, setShowDate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const savingRef = useRef(false);

  const accounts = useMemo(() => orderAccounts(snapshot.accounts), [snapshot.accounts]);
  const cards = useMemo(() => orderCards(snapshot.cards), [snapshot.cards]);
  const categories = useMemo(
    () => orderCategories(snapshot.categories, draft.kind),
    [snapshot.categories, draft.kind],
  );

  const previewCurrency = currencyOf(draft);
  const previewMinor = previewAmount(draft.amountText);
  const preview =
    previewMinor !== null && previewCurrency !== null
      ? formatMoney({ amountMinor: previewMinor, currency: previewCurrency })
      : '';

  function currencyOf(current: Draft): Currency | null {
    const source = current.source;
    if (source === null) return null;
    if (source.kind === 'card') return current.currency;
    return snapshot.accounts.find((candidate) => candidate.id === source.accountId)?.currency ?? null;
  }

  function chooseSource(source: TransactionSource): void {
    if (sameSource(draft.source, source)) return;
    update({ source, currency: 'ARS' });
  }

  function update(patch: Partial<Draft>): void {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
    setStatus(null);
  }

  function chooseDate(value: string): void {
    update({ date: isLocalDate(value) ? value : null });
  }

  async function save(): Promise<void> {
    if (savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const result = buildTransactionInput(draft, snapshot.accounts, snapshot.cards, new Date());
      if (!result.ok) {
        setError(draftErrorMessage(result.error));
        return;
      }
      try {
        await store.createTransaction(result.input);
      } catch (e) {
        setError(transactionErrorMessage(e));
        return;
      }
      const categoryName =
        snapshot.categories.find((category) => category.id === result.input.categoryId)?.name ?? '';
      const amount = formatMoney({ amountMinor: result.input.amountMinor, currency: result.input.currency });
      setStatus(`Guardado: ${amount} en ${categoryName}${statementSuffix(result.input.source, result.input.date)}`);
      setDraft((current) => ({ ...current, amountText: '', categoryId: null, note: '', date: null, currency: 'ARS' }));
      setShowDate(false);
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  function statementSuffix(source: TransactionSource, date: string): string {
    if (source.kind !== 'card' || !isLocalDate(date)) return '';
    const card = snapshot.cards.find((candidate) => candidate.id === source.cardId);
    if (card === undefined) return '';
    const period = statementFor(card, date);
    return period === null ? ' · sin resumen' : ` · resumen ${formatMonthLabel(period)}`;
  }

  function onSubmit(event: SyntheticEvent): void {
    event.preventDefault();
    void save();
  }

  function setKind(kind: CategoryKind): void {
    if (kind === draft.kind) return;
    update({
      kind,
      categoryId: null,
      source: sourceForKind(kind, draft.source, snapshot.transactions, snapshot.accounts),
    });
  }

  function openDate(): void {
    setShowDate(true);
  }

  function backToToday(): void {
    setShowDate(false);
    update({ date: null });
  }

  return (
    <form className="entry" onSubmit={onSubmit}>
      <div className="kind-toggle" role="group" aria-label="Tipo de movimiento">
        <button type="button" aria-pressed={draft.kind === 'expense'} onClick={() => { setKind('expense'); }}>
          Gasto
        </button>
        <button type="button" aria-pressed={draft.kind === 'income'} onClick={() => { setKind('income'); }}>
          Ingreso
        </button>
      </div>

      <div className="amount-row">
        <input
          className="amount-input"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Monto"
          aria-label="Monto"
          value={draft.amountText}
          onChange={(event) => { update({ amountText: event.target.value }); }}
        />
        <button type="submit" disabled={busy}>
          Guardar
        </button>
      </div>
      <p className="preview">{preview}</p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="status" aria-live="polite">
        {status}
      </p>

      <div className="category-grid" role="group" aria-label="Categoría">
        {categories.map((category) => (
          <button
            key={category.id}
            type="button"
            aria-pressed={draft.categoryId === category.id}
            onClick={() => { update({ categoryId: category.id }); }}
          >
            <span aria-hidden="true">{category.icon}</span> {category.name}
          </button>
        ))}
      </div>

      <div className="chips" role="group" aria-label="Medio de pago">
        {accounts.map((item) => (
          <button
            key={item.id}
            type="button"
            className="chip"
            aria-pressed={draft.source?.kind === 'account' && draft.source.accountId === item.id}
            onClick={() => { chooseSource({ kind: 'account', accountId: item.id }); }}
          >
            {item.name}
          </button>
        ))}
        {draft.kind === 'expense' &&
          cards.map((item) => (
          <button
            key={item.id}
            type="button"
            className="chip"
            aria-pressed={draft.source?.kind === 'card' && draft.source.cardId === item.id}
            onClick={() => { chooseSource({ kind: 'card', cardId: item.id }); }}
          >
            <span aria-hidden="true">💳</span> {item.name}
          </button>
        ))}
      </div>

      {draft.source?.kind === 'card' && (
        <div className="chips" role="group" aria-label="Moneda de la compra">
          {(['ARS', 'USD'] as const).map((code) => (
            <button
              key={code}
              type="button"
              className="chip"
              aria-pressed={draft.currency === code}
              onClick={() => { update({ currency: code }); }}
            >
              {code}
            </button>
          ))}
        </div>
      )}

      <div className="date-row">
        <button type="button" className="secondary" onClick={openDate}>
          {draft.date === null ? 'Hoy' : formatDayLabel(draft.date)}
        </button>
        {showDate && (
          <input
            type="date"
            aria-label="Fecha"
            value={draft.date ?? todayIn(new Date())}
            onChange={(event) => { chooseDate(event.target.value); }}
          />
        )}
        {(showDate || draft.date !== null) && (
          <button type="button" className="secondary" onClick={backToToday}>
            Volver a hoy
          </button>
        )}
      </div>

      <input
        type="text"
        placeholder="Nota (opcional)"
        aria-label="Nota"
        autoComplete="off"
        value={draft.note}
        onChange={(event) => { update({ note: event.target.value }); }}
      />
    </form>
  );
}
