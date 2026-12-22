import { useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { CategoryIcon, Icon } from './icons';
import {
  buildTransactionInput,
  draftFromTransaction,
  keepIdsOf,
  orderAccounts,
  orderCards,
  orderCategories,
  parseInstallments,
  previewAmount,
  previewInstallments,
  sourceForKind,
  suggestSource,
} from '../app';
import type { Draft, VaultSnapshot, VaultStore } from '../app';
import {
  DEFAULT_CREDIT_PROVIDER,
  budgetAlert,
  expensesLikePurchase,
  formatDayLabel,
  formatMonthLabel,
  formatMoney,
  isLocalDate,
  statementFor,
  todayIn,
} from '../domain';
import type { CategoryKind, Currency, Transaction, TransactionSource } from '../domain';
import { fullDate } from './credit-text';
import { alertLines } from './budget-text';
import { creditErrorMessage, draftErrorMessage, transactionErrorMessage } from './error-messages';
import { describeInstallments } from './installments-text';

/** Cargar uno nuevo, o editar uno existente con el mismo formulario. */
export type EntryMode =
  | { readonly kind: 'create' }
  | {
      readonly kind: 'edit';
      readonly transaction: Transaction;
      /** Se llama después de guardar, con el mensaje para mostrar. */
      readonly onSaved: (message: string) => void;
    };

interface QuickEntryProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  /** Por defecto, cargar. En edición, montalo con `key={transaction.id}`: el borrador sale del primer render. */
  readonly mode?: EntryMode;
}

const CREATE: EntryMode = { kind: 'create' };

const INSTALLMENT_CHOICES = [3, 6, 12] as const;

function sameSource(a: TransactionSource | null, b: TransactionSource): boolean {
  if (a === null) return false;
  if (a.kind === 'account' && b.kind === 'account') return a.accountId === b.accountId;
  if (a.kind === 'card' && b.kind === 'card') return a.cardId === b.cardId;
  return false;
}

export function QuickEntry({ snapshot, store, mode = CREATE }: QuickEntryProps) {
  const editing = mode.kind === 'edit' ? mode.transaction : null;
  const [draft, setDraft] = useState<Draft>(() =>
    editing === null
      ? {
          kind: 'expense',
          amountText: '',
          categoryId: null,
          source: suggestSource(snapshot.transactions, snapshot.accounts, snapshot.cards),
          currency: 'ARS',
          installmentsText: '1',
          date: null,
          note: '',
        }
      : draftFromTransaction(editing, snapshot.accounts, snapshot.cards, snapshot.categories),
  );
  const [showOtherInstallments, setShowOtherInstallments] = useState(false);
  const [showDate, setShowDate] = useState(editing !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  /** F10: cuánto lleva el presupuesto de lo recién guardado (docs/PLAN-F10.md, decisión 9). */
  const [budgetNote, setBudgetNote] = useState<readonly string[]>([]);
  /** F11 (D10): "Mercado Crédito" en "Pagado con". Guardar crea un crédito, no un gasto. */
  const [creditMode, setCreditMode] = useState(false);
  const [firstDue, setFirstDue] = useState('');
  const savingRef = useRef(false);

  // Al editar, lo archivado que ya usa el movimiento sigue en las listas.
  const keep = keepIdsOf(editing);
  const accounts = useMemo(
    () => orderAccounts(snapshot.accounts, keep.accountId),
    [snapshot.accounts, keep.accountId],
  );
  const cards = useMemo(() => orderCards(snapshot.cards, keep.cardId), [snapshot.cards, keep.cardId]);
  const categories = useMemo(
    () => orderCategories(snapshot.categories, draft.kind, keep.categoryId),
    [snapshot.categories, draft.kind, keep.categoryId],
  );

  // Un crédito de Mercado Crédito es en pesos, sea cual sea la cuenta elegida antes.
  const previewCurrency = creditMode ? 'ARS' : currencyOf(draft);
  const previewMinor = previewAmount(draft.amountText);
  const isCard = draft.source?.kind === 'card' || creditMode;
  const installmentAmounts = isCard ? previewInstallments(draft.amountText, draft.installmentsText) : null;
  const baseMoney =
    previewMinor !== null && previewCurrency !== null
      ? formatMoney({ amountMinor: previewMinor, currency: previewCurrency })
      : '';
  const preview =
    installmentAmounts !== null && installmentAmounts.length > 1 && previewCurrency !== null
      ? `${baseMoney} · ${describeInstallments(installmentAmounts, previewCurrency)}`
      : baseMoney;
  const chosenInstallments = parseInstallments(draft.installmentsText);
  // D9: con Mercado Crédito, un gasto ya cargado por el mismo total, a ±1 día, puede ser esta misma compra.
  const creditDuplicates =
    creditMode && previewMinor !== null && previewMinor > 0
      ? expensesLikePurchase(
          draft.date ?? todayIn(new Date()),
          [previewMinor],
          'ARS',
          snapshot.transactions,
          snapshot.categories,
        )
      : [];
  const otherOpen =
    showOtherInstallments ||
    (chosenInstallments === null
      ? draft.installmentsText !== '1'
      : chosenInstallments !== 1 && !INSTALLMENT_CHOICES.some((n) => n === chosenInstallments));

  function currencyOf(current: Draft): Currency | null {
    const source = current.source;
    if (source === null) return null;
    if (source.kind === 'card') return current.currency;
    return snapshot.accounts.find((candidate) => candidate.id === source.accountId)?.currency ?? null;
  }

  function chooseSource(source: TransactionSource): void {
    if (creditMode) setCreditMode(false);
    if (sameSource(draft.source, source) && !creditMode) return;
    setShowOtherInstallments(false);
    update({ source, currency: 'ARS', installmentsText: '1' });
  }

  function chooseInstallments(text: string): void {
    setShowOtherInstallments(false);
    update({ installmentsText: text });
  }

  function update(patch: Partial<Draft>): void {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
    setStatus(null);
    setBudgetNote([]);
  }

  function chooseDate(value: string): void {
    if (isLocalDate(value)) {
      update({ date: value });
      return;
    }
    // Al editar, borrar la fecha en el selector no la pasa a hoy: se queda la que tenía.
    if (editing === null) update({ date: null });
  }

  function chooseCredit(): void {
    if (creditMode) return;
    setCreditMode(true);
    setShowOtherInstallments(false);
    update({ currency: 'ARS', installmentsText: '1' });
  }

  /** D10: con Mercado Crédito, el monto es el total y se reparte en las cuotas; la compra no crea un gasto. */
  async function saveCredit(): Promise<void> {
    const amountMinor = previewAmount(draft.amountText);
    const count = parseInstallments(draft.installmentsText);
    if (amountMinor === null || amountMinor < 1) { setError('Escribí el monto.'); return; }
    if (draft.categoryId === null) { setError('Elegí una categoría.'); return; }
    if (count === null) { setError('Elegí entre 1 y 72 cuotas.'); return; }
    if (!isLocalDate(firstDue)) { setError('Escribí cuándo vence la primera cuota, como la muestra Mercado Pago.'); return; }
    try {
      const credit = await store.createCredit(
        {
          provider: DEFAULT_CREDIT_PROVIDER,
          description: draft.note,
          categoryId: draft.categoryId,
          currency: 'ARS',
          purchaseDate: draft.date ?? todayIn(new Date()),
          count,
          amount: { kind: count === 1 ? 'installment' : 'total', amountMinor },
          firstDue,
        },
        new Date(),
      );
      const first = credit.installments[0];
      const amount = formatMoney({ amountMinor: first?.amountMinor ?? amountMinor, currency: 'ARS' });
      const how = count === 1 ? `1 cuota de ${amount}` : `${String(count)} cuotas, la primera de ${amount}`;
      setStatus(`Guardado como crédito: ${how}, vence el ${first === undefined ? '' : fullDate(first.due)}. Cada cuota cuenta cuando la confirmás.`);
      setDraft((current) => ({ ...current, amountText: '', categoryId: null, note: '', date: null, installmentsText: '1' }));
      setFirstDue('');
      setShowDate(false);
    } catch (e) {
      setError(creditErrorMessage(e));
    }
  }

  async function save(): Promise<void> {
    if (savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    setBudgetNote([]);
    try {
      if (creditMode && mode.kind === 'create') {
        await saveCredit();
        return;
      }
      const result = buildTransactionInput(draft, snapshot.accounts, snapshot.cards, new Date());
      if (!result.ok) {
        setError(draftErrorMessage(result.error));
        return;
      }
      let created: Transaction | null = null;
      try {
        if (mode.kind === 'edit') await store.updateTransaction(mode.transaction.id, result.input);
        else created = await store.createTransaction(result.input);
      } catch (e) {
        setError(transactionErrorMessage(e));
        return;
      }
      const categoryName =
        snapshot.categories.find((category) => category.id === result.input.categoryId)?.name ?? '';
      const amount = formatMoney({ amountMinor: result.input.amountMinor, currency: result.input.currency });
      const saved = result.input.source;
      const count = saved.kind === 'card' ? saved.installments : 1;
      const how = count > 1 ? ` en ${String(count)} cuotas` : '';
      const message = `Guardado: ${amount}${how} · ${categoryName}${statementSuffix(saved, result.input.date, count)}`;
      if (mode.kind === 'edit') {
        mode.onSaved(message);
        return;
      }
      setStatus(message);
      if (created !== null) setBudgetNote(budgetNoteFor(created));
      setDraft((current) => ({
        ...current,
        amountText: '',
        categoryId: null,
        note: '',
        date: null,
        currency: 'ARS',
        installmentsText: '1',
      }));
      setShowOtherInstallments(false);
      setShowDate(false);
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  /** Las líneas del presupuesto del gasto recién creado, con el snapshot de después de guardar. Nunca lanza. */
  function budgetNoteFor(tx: Transaction): string[] {
    const after = store.getSnapshot();
    try {
      const alert = budgetAlert(tx, after.budgets, after.transactions, after.cards, after.categories);
      return alert === null ? [] : alertLines(alert, after.categories);
    } catch (e) {
      if (e instanceof RangeError) return [];
      throw e;
    }
  }

  function statementSuffix(source: TransactionSource, date: string, count: number): string {
    if (source.kind !== 'card' || !isLocalDate(date)) return '';
    const card = snapshot.cards.find((candidate) => candidate.id === source.cardId);
    if (card === undefined) return '';
    const period = statementFor(card, date);
    if (period === null) return ' · sin resumen';
    return ` · ${count > 1 ? 'desde ' : ''}resumen ${formatMonthLabel(period)}`;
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
      installmentsText: '1',
    });
    setCreditMode(false);
    setShowOtherInstallments(false);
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
          {editing === null ? 'Guardar' : 'Guardar cambios'}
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
        {budgetNote.map((line) => (
          <span key={line} className={line.startsWith('Ojo:') ? 'budget-note budget-note-alert' : 'budget-note'}>
            {line}
          </span>
        ))}
      </p>

      <div className="category-grid" role="group" aria-label="Categoría">
        {categories.map((category) => (
          <button
            key={category.id}
            type="button"
            aria-pressed={draft.categoryId === category.id}
            onClick={() => { update({ categoryId: category.id }); }}
          >
            <CategoryIcon icon={category.icon} />
            <span className="category-name">{category.name}</span>
          </button>
        ))}
      </div>

      <div className="chips" role="group" aria-label="Medio de pago">
        {accounts.map((item) => (
          <button
            key={item.id}
            type="button"
            className="chip"
            aria-pressed={!creditMode && draft.source?.kind === 'account' && draft.source.accountId === item.id}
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
            aria-pressed={!creditMode && draft.source?.kind === 'card' && draft.source.cardId === item.id}
            onClick={() => { chooseSource({ kind: 'card', cardId: item.id, installments: 1 }); }}
          >
            <Icon name="credit-card" /> {item.name}
          </button>
        ))}
        {draft.kind === 'expense' && editing === null && (
          <button type="button" className="chip" aria-pressed={creditMode} onClick={chooseCredit}>
            <Icon name="banknote" /> {DEFAULT_CREDIT_PROVIDER}
          </button>
        )}
      </div>

      {creditMode && creditDuplicates.length > 0 && (
        <p className="warning credit-warning">
          Ya tenés un gasto de {formatMoney({ amountMinor: creditDuplicates[0]?.amountMinor ?? 0, currency: 'ARS' })} del{' '}
          {formatDayLabel(creditDuplicates[0]?.date ?? todayIn(new Date()))}. Si es esta compra, borralo en el Historial: si no,
          se cuenta dos veces.
        </p>
      )}
      {creditMode && (
        <label className="field credit-first-due">
          <span>Vence la primera cuota</span>
          <input type="date" value={firstDue} onChange={(event) => { setFirstDue(event.target.value); setError(null); }} />
          <span className="hint">Copiala de Mercado Pago. La compra no se cuenta ahora: cada cuota cuenta cuando la confirmás.</span>
        </label>
      )}

      {draft.source?.kind === 'card' && !creditMode && (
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

      {(draft.source?.kind === 'card' || creditMode) && (
        <div className="chips" role="group" aria-label="Cuotas">
          <button
            type="button"
            className="chip"
            aria-pressed={!otherOpen && chosenInstallments === 1}
            onClick={() => { chooseInstallments('1'); }}
          >
            1 pago
          </button>
          {INSTALLMENT_CHOICES.map((count) => (
            <button
              key={count}
              type="button"
              className="chip"
              aria-pressed={!showOtherInstallments && chosenInstallments === count}
              onClick={() => { chooseInstallments(String(count)); }}
            >
              {String(count)}
            </button>
          ))}
          <button
            type="button"
            className="chip"
            aria-pressed={otherOpen}
            onClick={() => { setShowOtherInstallments(true); }}
          >
            Otra
          </button>
          {otherOpen && (
            <input
              className="installments-input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="2 a 72"
              aria-label="Cantidad de cuotas"
              value={draft.installmentsText}
              onChange={(event) => { update({ installmentsText: event.target.value }); }}
            />
          )}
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
