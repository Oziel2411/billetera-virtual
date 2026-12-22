// Créditos: compras en cuotas sin tarjeta (docs/PLAN-F11.md §4, F11b). Vive en Tarjetas y créditos.
import { useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { orderAccounts, orderCategories, previewAmount } from '../app';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  DEFAULT_CREDIT_PROVIDER,
  MAX_CREDIT_INSTALLMENTS,
  budgetAlert,
  compareDates,
  creditLabel,
  creditStatus,
  defaultPaymentAccount,
  expensesLikePurchase,
  financialCost,
  formatAmountInput,
  formatDayLabel,
  formatMoney,
  installmentAmounts,
  isLocalDate,
  linkCandidates,
  paidSaving,
  scheduleFrom,
  todayIn,
} from '../domain';
import type { Credit, CreditInput, CreditInstallment, Currency, LocalDate, Transaction } from '../domain';
import { alertLines } from './budget-text';
import {
  creditProgressText,
  financialCostText,
  fullDate,
  installmentStateText,
  installmentsRangeText,
  savingText,
  scheduleText,
} from './credit-text';
import { dueTargetId } from './DuesList';
import { creditErrorMessage } from './error-messages';
import { CategoryIcon } from './icons';

const INSTALLMENT_CHOICES = [1, 3, 6, 12] as const;

/** Una sola escritura a la vez para toda la sección, con el error del bloque que la pidió. */
function useCreditRun(): {
  readonly busy: boolean;
  readonly error: { readonly target: string; readonly message: string } | null;
  readonly run: (target: string, action: () => Promise<unknown>) => Promise<boolean>;
  /** Borra el error si es de ese bloque. */
  readonly clearError: (target: string) => void;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ readonly target: string; readonly message: string } | null>(null);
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
      setError({ target, message: creditErrorMessage(e) });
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

type Runner = ReturnType<typeof useCreditRun>;

function ErrorLine({ runner, target }: { readonly runner: Runner; readonly target: string }) {
  if (runner.error?.target !== target) return null;
  return (
    <p className="error" role="alert">
      {runner.error.message}
    </p>
  );
}

function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** Un monto escrito: centavos > 0, o `null`. */
function amountOf(text: string): number | null {
  const minor = previewAmount(text);
  return minor === null || minor < 1 ? null : minor;
}

// ---------------------------------------------------------------------------------------------------
// Crédito nuevo (también desde una fila del import, D9)

export interface CreditFormInitial {
  /** Fecha de la compra, por ejemplo la de la fila del reporte. */
  readonly purchaseDate: LocalDate;
  /** Monto de la fila del reporte: se propone como precio de contado y, con 1 cuota, como monto (V11). */
  readonly amountMinor: number;
}

interface CreditFormProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly initial?: CreditFormInitial;
  /** La clave de la fila del reporte: el crédito y la marca se guardan juntos (D9). */
  readonly importKey?: string;
  readonly submitLabel?: string;
  readonly onDone: (credit: Credit) => void;
  readonly onCancel?: () => void;
}

/**
 * El formulario corto de D3: arriba solo monto, categoría, cuotas y fecha de la primera cuota (vacía). Lo demás va en
 * "Más datos". Con 1 cuota no hay cronograma que mostrar.
 */
export function CreditForm({ snapshot, store, initial, importKey, submitLabel = 'Guardar crédito', onDone, onCancel }: CreditFormProps) {
  const today = todayIn(new Date());
  const initialText = initial === undefined ? '' : formatAmountInput(initial.amountMinor);
  const [amountText, setAmountText] = useState(initialText);
  const [amountIsTotal, setAmountIsTotal] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [countText, setCountText] = useState('1');
  const [otherCount, setOtherCount] = useState(false);
  const [firstDue, setFirstDue] = useState('');
  const [description, setDescription] = useState('');
  const [provider, setProvider] = useState(DEFAULT_CREDIT_PROVIDER);
  const [currency, setCurrency] = useState<Currency>('ARS');
  const [purchaseDate, setPurchaseDate] = useState<string>(initial?.purchaseDate ?? today);
  const [cashText, setCashText] = useState(initialText);
  const [error, setError] = useState<string | null>(null);
  const runner = useCreditRun();

  /**
   * Desde el import, el monto de la fila es el de la compra. Si pasás a más de 1 cuota sin haberlo tocado, deja de
   * ser el de cada cuota: se vacía y queda como precio de contado.
   */
  function chooseCount(text: string): void {
    if (initial !== undefined && text !== '1' && countText === '1' && amountText === initialText) {
      setAmountText('');
      if (cashText.trim() === '') setCashText(initialText);
    }
    // Al volver a 1 cuota sin haber escrito otro monto, vuelve el de la fila.
    if (initial !== undefined && text === '1' && countText !== '1' && amountText.trim() === '') setAmountText(initialText);
    setCountText(text);
  }

  const categories = useMemo(() => orderCategories(snapshot.categories, 'expense'), [snapshot.categories]);
  const providers = useMemo(
    () => [...new Set([DEFAULT_CREDIT_PROVIDER, ...snapshot.credits.map((credit) => credit.provider)])],
    [snapshot.credits],
  );
  const count = /^[0-9]{1,2}$/.test(countText) ? parseInt(countText, 10) : Number.NaN;
  const amount = amountOf(amountText);
  const validCount = Number.isSafeInteger(count) && count >= 1 && count <= MAX_CREDIT_INSTALLMENTS;

  const preview = useMemo(() => {
    if (amount === null || !validCount || !isLocalDate(firstDue)) return '';
    const dues = scheduleFrom(firstDue, count);
    if (dues === null) return '';
    let amounts: number[];
    try {
      amounts = amountIsTotal && count > 1 ? installmentAmounts(amount, count) : Array.from({ length: count }, () => amount);
    } catch {
      return '';
    }
    return scheduleText(amounts, dues, currency);
  }, [amount, validCount, count, firstDue, amountIsTotal, currency]);

  // D9: un gasto con ese monto, a ±1 día de la compra, podría ser esta misma compra cargada a mano.
  const duplicates = useMemo(() => {
    if (amount === null || !isLocalDate(purchaseDate)) return [];
    const cash = amountOf(cashText);
    const total = validCount ? (amountIsTotal || count === 1 ? amount : amount * count) : amount;
    const amounts = cash === null ? [total] : [total, cash];
    return expensesLikePurchase(purchaseDate, amounts, currency, snapshot.transactions, snapshot.categories);
  }, [amount, cashText, purchaseDate, currency, validCount, amountIsTotal, count, snapshot.transactions, snapshot.categories]);

  async function submit(event: SyntheticEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    if (amount === null) { setError('Escribí el monto.'); return; }
    if (categoryId === '') { setError('Elegí una categoría.'); return; }
    if (!validCount) { setError(`Elegí entre 1 y ${String(MAX_CREDIT_INSTALLMENTS)} cuotas.`); return; }
    if (!isLocalDate(firstDue)) { setError('Escribí la fecha de vencimiento de la primera cuota, como la muestra el proveedor.'); return; }
    const cash = cashText.trim() === '' ? undefined : amountOf(cashText);
    if (cash === null) { setError('Revisá el precio de contado.'); return; }
    const input: CreditInput = {
      provider,
      description,
      categoryId,
      currency,
      purchaseDate,
      ...(cash === undefined ? {} : { cashPriceMinor: cash }),
      count,
      amount: { kind: amountIsTotal && count > 1 ? 'total' : 'installment', amountMinor: amount },
      firstDue,
    };
    const saved: { credit: Credit | null } = { credit: null };
    await runner.run('form', async () => {
      saved.credit = await store.createCredit(input, new Date(), importKey);
    });
    if (saved.credit !== null) onDone(saved.credit);
  }

  return (
    <form className="credit-form" onSubmit={(event) => { void submit(event); }}>
      <label className="field">
        <span>{count > 1 && amountIsTotal ? 'Total a pagar' : count > 1 ? 'Monto de cada cuota' : 'Monto'}</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={amountText}
          onChange={(event) => { setAmountText(event.target.value); }}
        />
      </label>
      <label className="field">
        <span>Categoría</span>
        <select value={categoryId} onChange={(event) => { setCategoryId(event.target.value); }}>
          <option value="">Elegí…</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.icon} {category.name}
            </option>
          ))}
        </select>
      </label>
      <div className="chips" role="group" aria-label="Cuotas del crédito">
        {INSTALLMENT_CHOICES.map((choice) => (
          <button
            key={choice}
            type="button"
            className="chip"
            aria-pressed={!otherCount && count === choice}
            onClick={() => { setOtherCount(false); chooseCount(String(choice)); }}
          >
            {choice === 1 ? '1 cuota' : String(choice)}
          </button>
        ))}
        <button type="button" className="chip" aria-pressed={otherCount} onClick={() => { setOtherCount(true); }}>
          Otra
        </button>
        {otherCount && (
          <input
            className="installments-input"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="1 a 72"
            aria-label="Cantidad de cuotas del crédito"
            value={countText}
            onChange={(event) => { chooseCount(event.target.value); }}
          />
        )}
      </div>
      {count > 1 && (
        <label className="check">
          <input type="checkbox" checked={amountIsTotal} onChange={(event) => { setAmountIsTotal(event.target.checked); }} />
          <span>El monto es el total, no cada cuota</span>
        </label>
      )}
      <label className="field">
        <span>Vence la primera cuota</span>
        <input type="date" value={firstDue} onChange={(event) => { setFirstDue(event.target.value); }} />
        <span className="hint">Copiala del proveedor: no siempre es un mes después de la compra.</span>
      </label>
      {preview !== '' && <p className="hint credit-schedule">{preview}</p>}

      <details className="credit-more">
        <summary>Más datos</summary>
        <label className="field">
          <span>Qué compraste (opcional)</span>
          <input type="text" maxLength={200} autoComplete="off" value={description} onChange={(event) => { setDescription(event.target.value); }} />
        </label>
        <label className="field">
          <span>Proveedor</span>
          <input
            type="text"
            maxLength={40}
            autoComplete="off"
            list="credit-providers"
            value={provider}
            onChange={(event) => { setProvider(event.target.value); }}
          />
          <datalist id="credit-providers">
            {providers.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </label>
        <div className="chips" role="group" aria-label="Moneda del crédito">
          {(['ARS', 'USD'] as const).map((code) => (
            <button key={code} type="button" className="chip" aria-pressed={currency === code} onClick={() => { setCurrency(code); }}>
              {code === 'ARS' ? 'Pesos' : 'Dólares'}
            </button>
          ))}
        </div>
        <label className="field">
          <span>Fecha de la compra</span>
          <input type="date" value={purchaseDate} onChange={(event) => { setPurchaseDate(event.target.value); }} />
        </label>
        <label className="field">
          <span>Precio de contado (opcional)</span>
          <input type="text" inputMode="decimal" autoComplete="off" value={cashText} onChange={(event) => { setCashText(event.target.value); }} />
        </label>
      </details>

      {duplicates.length > 0 && (
        <p className="warning credit-warning">
          Ya tenés un gasto de {money(duplicates[0]?.amountMinor ?? 0, currency)} del {formatDayLabel(duplicates[0]?.date ?? today)}.
          Si es esta compra, borralo en el Historial: si no, se cuenta dos veces.
        </p>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ErrorLine runner={runner} target="form" />
      <div className="card-actions">
        <button type="submit" disabled={runner.busy}>
          {submitLabel}
        </button>
        {onCancel !== undefined && (
          <button type="button" className="secondary" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------
// Pagar (D4 a D6)

interface PayFormProps {
  readonly credit: Credit;
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  /** La primera cuota a pagar. */
  readonly first: CreditInstallment;
  /** "Pagar varias": deja elegir hasta qué cuota. */
  readonly several: boolean;
  readonly runner: Runner;
  readonly onDone: (message: string, budgetLines: readonly string[]) => void;
  readonly onCancel: () => void;
}

function PayForm({ credit, snapshot, store, first, several, runner, onDone, onCancel }: PayFormProps) {
  const today = todayIn(new Date());
  const unpaid = credit.installments.filter((item) => item.payment === undefined && item.number >= first.number);
  // El grupo tiene que ser consecutivo: hasta la primera ya pagada.
  const consecutive: CreditInstallment[] = [];
  for (const item of unpaid) {
    if (item.number !== first.number + consecutive.length) break;
    consecutive.push(item);
  }
  const [last, setLast] = useState(several ? (consecutive[consecutive.length - 1]?.number ?? first.number) : first.number);
  const [date, setDate] = useState<string>(compareDates(first.due, today) <= 0 ? first.due : today);
  const accounts = useMemo(
    () => orderAccounts(snapshot.accounts).filter((account) => account.currency === credit.currency),
    [snapshot.accounts, credit.currency],
  );
  const suggested = defaultPaymentAccount(credit, accounts);
  const [accountId, setAccountId] = useState(suggested?.id ?? '');
  const [changingAccount, setChangingAccount] = useState(false);
  const [less, setLess] = useState(false);
  const [chargedText, setChargedText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);

  const numbers = consecutive.filter((item) => item.number <= last).map((item) => item.number);
  const sum = consecutive.filter((item) => item.number <= last).reduce((total, item) => total + item.amountMinor, 0);
  const charged = less ? amountOf(chargedText) : null;
  const candidates = numbers.length === 1 ? linkCandidates(credit, first.number, snapshot.transactions, snapshot.categories) : [];
  const account = accounts.find((item) => item.id === accountId);
  const total = credit.installments.length;
  const range = installmentsRangeText(numbers[0] ?? first.number, numbers[numbers.length - 1] ?? first.number, total);
  const isConfirm = compareDates(first.due, today) <= 0;

  function budgetNote(tx: Transaction): string[] {
    const after = store.getSnapshot();
    try {
      const alert = budgetAlert(tx, after.budgets, after.transactions, after.cards, after.categories);
      return alert === null ? [] : alertLines(alert, after.categories);
    } catch (e) {
      if (e instanceof RangeError) return [];
      throw e;
    }
  }

  async function pay(): Promise<void> {
    setError(null);
    if (!isLocalDate(date)) { setError('Revisá la fecha.'); return; }
    if (account === undefined) { setError('Elegí la cuenta.'); return; }
    if (less) {
      if (charged === null) { setError('Escribí cuánto te cobraron.'); return; }
      if (charged >= sum) { setError(`Tiene que ser menor que ${money(sum, credit.currency)}.`); return; }
    }
    const saved: { tx: Transaction | null } = { tx: null };
    const ok = await runner.run(credit.id, async () => {
      const paid = await store.payInstallments(credit.id, numbers, {
        date,
        accountId: account.id,
        ...(less && charged !== null ? { chargedMinor: charged } : {}),
      });
      saved.tx = paid.transaction;
    });
    const tx = saved.tx;
    if (!ok || tx === null) return;
    onDone(`Guardado: ${range.toLowerCase()}, ${money(tx.amountMinor, credit.currency)} desde ${account.name}`, budgetNote(tx));
  }

  async function link(tx: Transaction): Promise<void> {
    const ok = await runner.run(credit.id, () => store.linkInstallment(credit.id, first.number, tx.id));
    if (ok) onDone(`Guardado: ${range.toLowerCase()} vinculada a un gasto que ya tenías`, []);
  }

  async function markNone(): Promise<void> {
    if (!isLocalDate(date)) { setError('Revisá la fecha.'); return; }
    const ok = await runner.run(credit.id, () => store.markInstallmentPaid(credit.id, first.number, date));
    if (ok) onDone(`Guardado: ${range.toLowerCase()} marcada sin movimiento`, []);
  }

  return (
    <div className="credit-pay">
      <p>
        <strong>{range}</strong> · {money(sum, credit.currency)}
      </p>
      {several && consecutive.length > 1 && (
        <label className="field">
          <span>Hasta la cuota</span>
          <select value={last} onChange={(event) => { setLast(parseInt(event.target.value, 10)); }}>
            {consecutive.map((item) => (
              <option key={item.number} value={item.number}>
                {String(item.number)} · {fullDate(item.due)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span>Fecha del pago</span>
        <input type="date" value={date} onChange={(event) => { setDate(event.target.value); }} />
      </label>
      {changingAccount || account === undefined ? (
        <label className="field">
          <span>Cuenta</span>
          <select value={accountId} onChange={(event) => { setAccountId(event.target.value); }}>
            <option value="">Elegí…</option>
            {accounts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {accounts.length === 0 && (
            <span className="hint">
              Necesitás una cuenta en {credit.currency === 'ARS' ? 'pesos' : 'dólares'} para registrar el pago.
            </span>
          )}
        </label>
      ) : (
        <p className="credit-account">
          Desde {account.name}{' '}
          <button type="button" className="link-button" onClick={() => { setChangingAccount(true); }}>
            Cambiar
          </button>
        </p>
      )}
      <label className="check">
        <input type="checkbox" checked={less} onChange={(event) => { setLess(event.target.checked); }} />
        <span>Me cobraron menos</span>
      </label>
      {less && (
        <label className="field">
          <span>Monto cobrado</span>
          <input type="text" inputMode="decimal" autoComplete="off" value={chargedText} onChange={(event) => { setChargedText(event.target.value); }} />
          {charged !== null && charged < sum && <span className="hint">{savingText(sum - charged, credit.currency)}</span>}
        </label>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="card-actions">
        <button type="button" disabled={runner.busy || accounts.length === 0} onClick={() => { void pay(); }}>
          {isConfirm ? 'Confirmar' : 'Pagar'}
        </button>
        {numbers.length === 1 && (
          <button type="button" className="secondary" disabled={runner.busy} onClick={() => { setLinking((current) => !current); }}>
            Ya está cargado
          </button>
        )}
        {numbers.length === 1 && (
          <button type="button" className="secondary" disabled={runner.busy} onClick={() => { void markNone(); }}>
            Marcar sin movimiento
          </button>
        )}
        <button type="button" className="secondary" onClick={onCancel}>
          Cancelar
        </button>
      </div>
      {linking && (
        <div className="credit-link">
          {candidates.length === 0 ? (
            <p className="hint">
              No hay un gasto de {money(first.amountMinor, credit.currency)} cerca del {fullDate(first.due)}. Cargalo o
              importalo, y volvé.
            </p>
          ) : (
            candidates.map((tx) => (
              <div key={tx.id} className="import-match">
                <p>
                  {money(tx.amountMinor, tx.currency)} · {formatDayLabel(tx.date)}
                  {tx.note !== '' && ` · ${tx.note}`}
                </p>
                <button type="button" className="chip" disabled={runner.busy} onClick={() => { void link(tx); }}>
                  Es este
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// Un crédito

interface CreditPanelProps {
  readonly credit: Credit;
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore | null;
  readonly runner: Runner;
}

type Paying = { readonly number: number; readonly several: boolean } | null;

function CreditPanel({ credit, snapshot, store, runner }: CreditPanelProps) {
  const today = todayIn(new Date());
  const status = creditStatus(credit, today);
  const cost = financialCost(credit);
  const category = snapshot.categories.find((item) => item.id === credit.categoryId);
  const [showAll, setShowAll] = useState(false);
  const [paying, setPaying] = useState<Paying>(null);
  const [editing, setEditing] = useState<{ readonly number: number; readonly due: string; readonly amount: string } | null>(null);
  const [editingCredit, setEditingCredit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState<{ readonly text: string; readonly lines: readonly string[] } | null>(null);
  const label = creditLabel(credit, snapshot.categories);

  /** El error del store al corregir es de cada cuota: `${credit.id}:edit:${número}`. */
  const editTarget = (number: number): string => `${credit.id}:edit:${String(number)}`;

  function closeEditing(): void {
    if (editing !== null) runner.clearError(editTarget(editing.number));
    setEditing(null);
    setEditError(null);
  }

  function startPay(number: number, several: boolean): void {
    setMessage(null);
    closeEditing();
    setPaying({ number, several });
  }

  async function saveInstallment(): Promise<void> {
    if (store === null || editing === null) return;
    const amount = amountOf(editing.amount);
    if (amount === null) {
      setEditError('Revisá el monto de la cuota.');
      return;
    }
    if (!isLocalDate(editing.due)) {
      setEditError('Revisá la fecha de la cuota.');
      return;
    }
    setEditError(null);
    // El error (por ejemplo, una fecha que pisa la de la cuota vecina) va dentro del formulario, no arriba de la lista.
    const ok = await runner.run(editTarget(editing.number), () =>
      store.editInstallment(credit.id, editing.number, { due: editing.due, amountMinor: amount }),
    );
    if (ok) setEditing(null);
  }

  async function undo(item: CreditInstallment): Promise<void> {
    if (store === null) return;
    setMessage(null);
    await runner.run(credit.id, () => store.unpayInstallment(credit.id, item.number));
  }

  const payingItem = paying === null ? undefined : credit.installments.find((item) => item.number === paying.number);

  function installmentRow(item: CreditInstallment, compact: boolean) {
    const saving = item.payment?.kind === 'transaction' ? paidSaving(credit, item.payment.transactionId, snapshot.transactions) : null;
    const unpaidConfirm = item.payment === undefined && compareDates(item.due, today) <= 0;
    // La fecha del gasto vinculado, por si se editó en el Historial después de pagar.
    const payment = item.payment;
    const paidTx = payment?.kind === 'transaction' ? snapshot.transactions.find((tx) => tx.id === payment.transactionId) : undefined;
    const shown: CreditInstallment =
      payment?.kind === 'transaction' && paidTx !== undefined ? { ...item, payment: { ...payment, date: paidTx.date } } : item;
    return (
      <li key={item.number} className="credit-installment">
        <span className="credit-installment-main">
          <span>
            {compact ? `Próxima: cuota ${String(item.number)}` : `Cuota ${String(item.number)}`} · {money(item.amountMinor, credit.currency)}
          </span>
          <span className={`status-pill ${item.payment !== undefined ? 'status-success' : unpaidConfirm ? 'status-warning' : 'status-neutral'}`}>
            {installmentStateText(shown, today)}
          </span>
          {saving !== null && <span className="hint">{savingText(saving, credit.currency)}</span>}
        </span>
        {store !== null && editing?.number !== item.number && (
          <span className="card-actions">
            {item.payment === undefined ? (
              <>
                <button type="button" disabled={runner.busy} onClick={() => { startPay(item.number, false); }}>
                  {unpaidConfirm ? 'Confirmar' : 'Pagar'}
                </button>
                {!compact && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={runner.busy}
                    onClick={() => {
                      setPaying(null);
                      closeEditing();
                      runner.clearError(editTarget(item.number));
                      setEditing({
                        number: item.number,
                        due: item.due,
                        amount: formatAmountInput(item.amountMinor),
                      });
                    }}
                  >
                    Corregir
                  </button>
                )}
              </>
            ) : (
              !compact && (
                <button type="button" className="secondary" disabled={runner.busy} onClick={() => { void undo(item); }}>
                  Deshacer el pago
                </button>
              )
            )}
          </span>
        )}
        {editing?.number === item.number && (
          <span className="credit-edit">
            <label className="field">
              <span>Vence</span>
              <input type="date" value={editing.due} onChange={(event) => { setEditing({ ...editing, due: event.target.value }); }} />
            </label>
            <label className="field">
              <span>Monto</span>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={editing.amount}
                onChange={(event) => { setEditing({ ...editing, amount: event.target.value }); }}
              />
            </label>
            <ErrorLine runner={runner} target={editTarget(editing.number)} />
            {editError !== null && (
              <span className="error" role="alert">
                {editError}
              </span>
            )}
            <span className="card-actions">
              <button type="button" disabled={runner.busy} onClick={() => { void saveInstallment(); }}>
                Guardar
              </button>
              <button type="button" className="secondary" onClick={closeEditing}>
                Cancelar
              </button>
            </span>
          </span>
        )}
      </li>
    );
  }

  return (
    <section className="card-panel credit-panel" id={dueTargetId('credit', credit.id)} tabIndex={-1} aria-label={label}>
      <header className="credit-head">
        {category !== undefined && <CategoryIcon icon={category.icon} />}
        <span className="credit-title">
          <strong>{label}</strong>
          <span className="hint">
            {credit.provider} · compra del {fullDate(credit.purchaseDate)}
          </span>
        </span>
      </header>
      <p>{creditProgressText(status, credit.currency)}</p>
      {cost !== null && <p className="hint">{financialCostText(cost, credit.currency)}</p>}

      {status.next !== null && !showAll && <ul className="credit-installments">{installmentRow(status.next, true)}</ul>}

      {store !== null && paying !== null && payingItem !== undefined && (
        <PayForm
          // Cada apertura es un formulario nuevo: "Pagar varias" y una sola cuota no comparten estado.
          key={`${String(paying.number)}-${String(paying.several)}`}
          credit={credit}
          snapshot={snapshot}
          store={store}
          first={payingItem}
          several={paying.several}
          runner={runner}
          onDone={(text, lines) => {
            setPaying(null);
            setMessage({ text, lines });
          }}
          onCancel={() => { setPaying(null); }}
        />
      )}
      {message !== null && (
        <p className="status" aria-live="polite">
          {message.text}
          {message.lines.map((line) => (
            <span key={line} className={line.startsWith('Ojo:') ? 'budget-note budget-note-alert' : 'budget-note'}>
              {line}
            </span>
          ))}
        </p>
      )}
      <ErrorLine runner={runner} target={credit.id} />

      <div className="card-actions">
        <button type="button" className="secondary" aria-expanded={showAll} onClick={() => { setShowAll((current) => !current); }}>
          {showAll ? 'Ocultar cuotas' : 'Ver cuotas'}
        </button>
        {store !== null && status.pendingCount > 1 && status.next !== null && (
          <button type="button" className="secondary" disabled={runner.busy} onClick={() => { if (status.next !== null) startPay(status.next.number, true); }}>
            Pagar varias
          </button>
        )}
      </div>
      {showAll && <ul className="credit-installments">{credit.installments.map((item) => installmentRow(item, false))}</ul>}

      {store !== null && (
        <details className="card-options">
          <summary>Opciones</summary>
          {editingCredit ? (
            <CreditEdit
              credit={credit}
              snapshot={snapshot}
              runner={runner}
              onSave={(input) => runner.run(credit.id, () => store.editCredit(credit.id, input))}
              onClose={() => { setEditingCredit(false); }}
            />
          ) : (
            <div className="card-actions">
              <button type="button" className="secondary" onClick={() => { setEditingCredit(true); }}>
                Editar
              </button>
              {confirmDelete ? (
                <>
                  <span className="hint">Se borra el crédito con su cronograma.</span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={runner.busy}
                    onClick={() => { void runner.run(credit.id, () => store.deleteCredit(credit.id)); }}
                  >
                    Borrar
                  </button>
                  <button type="button" className="secondary" onClick={() => { setConfirmDelete(false); }}>
                    No
                  </button>
                </>
              ) : (
                <button type="button" className="secondary" onClick={() => { setConfirmDelete(true); }}>
                  Borrar…
                </button>
              )}
            </div>
          )}
        </details>
      )}
    </section>
  );
}

interface CreditEditProps {
  readonly credit: Credit;
  readonly snapshot: VaultSnapshot;
  readonly runner: Runner;
  readonly onSave: (input: { provider: string; description: string; categoryId: string; cashPriceMinor: number | null }) => Promise<boolean>;
  readonly onClose: () => void;
}

function CreditEdit({ credit, snapshot, runner, onSave, onClose }: CreditEditProps) {
  const [provider, setProvider] = useState(credit.provider);
  const [description, setDescription] = useState(credit.description);
  const [categoryId, setCategoryId] = useState(credit.categoryId);
  const [cashText, setCashText] = useState(
    credit.cashPriceMinor === undefined ? '' : formatAmountInput(credit.cashPriceMinor),
  );
  const [error, setError] = useState<string | null>(null);
  const categories = useMemo(() => orderCategories(snapshot.categories, 'expense', credit.categoryId), [snapshot.categories, credit.categoryId]);

  async function save(): Promise<void> {
    const cash = cashText.trim() === '' ? null : amountOf(cashText);
    if (cash === null && cashText.trim() !== '') {
      setError('Revisá el precio de contado.');
      return;
    }
    setError(null);
    const ok = await onSave({ provider, description, categoryId, cashPriceMinor: cash });
    if (ok) onClose();
  }

  return (
    <div className="credit-form">
      <label className="field">
        <span>Qué compraste</span>
        <input type="text" maxLength={200} value={description} onChange={(event) => { setDescription(event.target.value); }} />
      </label>
      <label className="field">
        <span>Proveedor</span>
        <input type="text" maxLength={40} value={provider} onChange={(event) => { setProvider(event.target.value); }} />
      </label>
      <label className="field">
        <span>Categoría</span>
        <select value={categoryId} onChange={(event) => { setCategoryId(event.target.value); }}>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.icon} {category.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Precio de contado (opcional)</span>
        <input type="text" inputMode="decimal" value={cashText} onChange={(event) => { setCashText(event.target.value); }} />
      </label>
      <p className="hint">Cambiar la categoría no cambia los gastos de las cuotas ya pagadas.</p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="card-actions">
        <button type="button" disabled={runner.busy} onClick={() => { void save(); }}>
          Guardar
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// La sección

interface CreditsSectionProps {
  readonly snapshot: VaultSnapshot;
  /** `null` en modo consulta: se ve sin botones (D16). */
  readonly store: VaultStore | null;
}

/** Créditos, debajo de las tarjetas (D10): los que tienen cuotas pendientes primero, por próximo vencimiento. */
export function CreditsSection({ snapshot, store }: CreditsSectionProps) {
  const runner = useCreditRun();
  const [adding, setAdding] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const today = todayIn(new Date());

  const ordered = useMemo(() => {
    const withNext = snapshot.credits.map((credit) => ({ credit, next: creditStatus(credit, today).next }));
    return withNext
      .sort((a, b) => {
        if (a.next === null || b.next === null) return a.next === null ? (b.next === null ? 0 : 1) : -1;
        return compareDates(a.next.due, b.next.due);
      })
      .map((item) => item.credit);
  }, [snapshot.credits, today]);

  return (
    <section className="credits-section" aria-labelledby="credits-title">
      <h2 id="credits-title">Créditos</h2>
      <p className="hint">Compras en cuotas sin tarjeta. Cada cuota cuenta como gasto cuando la pagás.</p>
      {ordered.length === 0 && (
        <p className="hint">
          Todavía no tenés créditos. Si comprás en cuotas sin tarjeta, cargalo acá y te aviso antes de cada vencimiento.
        </p>
      )}
      {ordered.map((credit) => (
        <CreditPanel key={credit.id} credit={credit} snapshot={snapshot} store={store} runner={runner} />
      ))}
      {saved !== null && (
        <p className="status" aria-live="polite">
          {saved}
        </p>
      )}
      {store !== null &&
        (adding ? (
          <section className="card-panel">
            <h3>Nuevo crédito</h3>
            <CreditForm
              snapshot={snapshot}
              store={store}
              onDone={(credit) => {
                setAdding(false);
                const first = credit.installments[0];
                setSaved(
                  first === undefined
                    ? 'Guardado'
                    : `Guardado: ${creditLabel(credit, snapshot.categories)}, la primera cuota vence el ${fullDate(first.due)}`,
                );
              }}
              onCancel={() => { setAdding(false); }}
            />
          </section>
        ) : (
          <div className="card-actions">
            <button type="button" onClick={() => { setSaved(null); setAdding(true); }}>
              Nuevo crédito
            </button>
          </div>
        ))}
      <p className="hint">Si importás el reporte de Mercado Pago, el pago de una cuota se concilia con «Ya lo cargué».</p>
    </section>
  );
}
