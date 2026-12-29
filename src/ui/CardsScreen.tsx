import { useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { CategoryIcon, Icon, IconBadge } from './icons';
import { orderCards, previewAmount } from '../app';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  AmountParseError,
  DOLLAR_TYPES,
  arsForUsd,
  chargesInPeriod,
  closingOf,
  dueOf,
  formatDayLabel,
  formatMoney,
  formatMonthLabel,
  isLocalDate,
  isStatementLocked,
  parseAmountInput,
  pendingAfter,
  pendingMinimum,
  shiftMonth,
  statementBalance,
  statementFor,
  todayIn,
  usdFromArs,
} from '../domain';
import type {
  Card,
  CardPayment,
  Category,
  Currency,
  DollarType,
  PaymentInput,
  Transaction,
  YearMonth,
} from '../domain';
import { cardErrorMessage, draftErrorMessage, paymentErrorMessage } from './error-messages';
import { minimumAmounts, pendingMinimumText } from './statement-text';
import { CreditsSection } from './CreditsSection';
import { DuesList, dueTargetId } from './DuesList';
import { STATUS_LABELS, periodToPay, statementStatus } from './card-overview';
import type { StatementStatus, StatementSummary } from './card-overview';

const DOLLAR_LABELS: Record<DollarType, string> = {
  oficial: 'Oficial',
  mep: 'MEP',
  blue: 'Blue',
  tarjeta: 'Tarjeta',
  cripto: 'Cripto',
  otro: 'Otro',
};

const DEBT_CURRENCIES: readonly Currency[] = ['ARS', 'USD'];

interface GuardError {
  /** Id de la tarjeta, `'new'` para el alta o `${cardId}:${period}` para la corrección de un resumen. */
  readonly target: string;
  readonly message: string;
}

interface Guard {
  readonly busy: boolean;
  readonly error: GuardError | null;
  readonly run: (
    target: string,
    action: () => Promise<unknown>,
    format?: (error: unknown) => string,
  ) => Promise<boolean>;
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
  /** `null` en modo consulta (F8b): sin Nueva tarjeta, sin editar y sin pagos. */
  readonly store: VaultStore | null;
  /** Sin él no se pinta «Volver»: el encabezado de la app (R6b) cumple esa función. */
  readonly onBack?: () => void;
  /** Abre Recurrentes desde un vencimiento (F11). */
  readonly onOpenRecurring?: () => void;
  /** Abre Importar para agregar una tarjeta con su resumen (R5). */
  readonly onOpenImport?: () => void;
  /** `false` cuando el título ya está en el encabezado de la app. */
  readonly showHeading?: boolean;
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

  async function run(
    target: string,
    action: () => Promise<unknown>,
    format: (error: unknown) => string = cardErrorMessage,
  ): Promise<boolean> {
    if (runningRef.current) return false;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError({ target, message: format(e) });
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
  readonly payments: readonly CardPayment[];
  readonly store: VaultStore | null;
  readonly guard: Guard;
}

/** Monto en centavos o el mensaje de error: nunca lanza. */
function readAmount(text: string): { readonly minor: number } | { readonly message: string } {
  try {
    const minor = parseAmountInput(text);
    if (minor === 0) return { message: draftErrorMessage({ field: 'amount', reason: 'zero' }) };
    return { minor };
  } catch (error) {
    if (error instanceof AmountParseError) {
      return { message: draftErrorMessage({ field: 'amount', reason: error.reason }) };
    }
    return { message: 'Revisá el monto.' };
  }
}

/** Dólares cancelados (centavos) por pesos y cotización; `null` si algún dato no sirve. Nunca lanza: se usa al renderizar. */
function previewCancelled(arsText: string, rateText: string): number | null {
  const ars = previewAmount(arsText);
  const rate = previewAmount(rateText);
  if (ars === null || rate === null) return null;
  try {
    const usd = usdFromArs(ars, rate);
    return usd > 0 ? usd : null;
  } catch {
    return null;
  }
}

/** Los pesos (centavos) que cuesta pagar todos los dólares a esa cotización; `null` si no se puede calcular. */
function previewTotalArs(usdMinor: number, rateText: string): number | null {
  const rate = previewAmount(rateText);
  if (rate === null) return null;
  try {
    return arsForUsd(usdMinor, rate);
  } catch {
    return null;
  }
}

/** La moneda con saldo pendiente; si hay de las dos (o de ninguna), ARS. */
function defaultDebtCurrency(balance: Record<Currency, number> | null): Currency {
  if (balance !== null && balance.ARS <= 0 && balance.USD > 0) return 'USD';
  return 'ARS';
}

interface PaymentFormProps {
  readonly card: Card;
  readonly period: YearMonth;
  readonly target: string;
  readonly balance: Record<Currency, number> | null;
  readonly store: VaultStore;
  readonly guard: Guard;
  readonly onClose: () => void;
}

function PaymentForm({ card, period, target, balance, store, guard, onClose }: PaymentFormProps) {
  const { busy, run, clearError } = guard;
  const [debtCurrency, setDebtCurrency] = useState<Currency>(() => defaultDebtCurrency(balance));
  const [paidIn, setPaidIn] = useState<'USD' | 'ARS'>('USD');
  const [otherAmount, setOtherAmount] = useState(false);
  const [amountText, setAmountText] = useState('');
  const [rateText, setRateText] = useState('');
  const [dollarType, setDollarType] = useState<DollarType | null>(null);
  const [dateText, setDateText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const payTarget = `${target}:pay`;
  const inPesos = debtCurrency === 'USD' && paidIn === 'ARS';
  const cancelled = inPesos ? previewCancelled(amountText, rateText) : null;
  /** Lo que falta pagar en esa moneda: el "Pago total" (R5). */
  const remaining = Math.max(balance?.[debtCurrency] ?? 0, 0);
  const payAll = remaining > 0 && !otherAmount;
  const totalArs = inPesos && payAll ? previewTotalArs(remaining, rateText) : null;

  function touch(): void {
    clearError(payTarget);
    setFormError(null);
  }

  function build(): PaymentInput | null {
    const amount = payAll ? { minor: remaining } : readAmount(amountText);
    if ('message' in amount) {
      setFormError(amount.message);
      return null;
    }
    const date = dateText === '' ? todayIn(new Date()) : dateText;
    const base = { cardId: card.id, statement: period, date, debtCurrency };
    if (!inPesos) return { ...base, appliedMinor: amount.minor };
    const rate = readAmount(rateText);
    if ('message' in rate) {
      setFormError(`Cotización: ${rate.message}`);
      return null;
    }
    if (dollarType === null) {
      setFormError('Elegí el tipo de dólar.');
      return null;
    }
    if (payAll) {
      if (totalArs === null) {
        setFormError('Revisá la cotización.');
        return null;
      }
      return {
        ...base,
        appliedMinor: remaining,
        conversion: { paidArsMinor: totalArs, rateMinor: rate.minor, dollarType },
      };
    }
    let applied: number;
    try {
      applied = usdFromArs(amount.minor, rate.minor);
    } catch {
      setFormError('Revisá el monto y la cotización.');
      return null;
    }
    if (applied < 1) {
      setFormError('Con ese monto y esa cotización no se cancela ni un centavo de dólar.');
      return null;
    }
    return {
      ...base,
      appliedMinor: applied,
      conversion: { paidArsMinor: amount.minor, rateMinor: rate.minor, dollarType },
    };
  }

  async function submit(event: SyntheticEvent): Promise<void> {
    event.preventDefault();
    const input = build();
    if (input === null) return;
    const ok = await run(payTarget, () => store.createPayment(input), paymentErrorMessage);
    if (ok) onClose();
  }

  return (
    <form className="payment-form" onSubmit={(event) => void submit(event)}>
      <p className="hint">Registrar un pago de este resumen.</p>
      <div className="chips" role="group" aria-label="Deuda que se paga">
        {DEBT_CURRENCIES.map((code) => (
          <button
            key={code}
            type="button"
            className="chip"
            aria-pressed={debtCurrency === code}
            onClick={() => { touch(); setDebtCurrency(code); }}
          >
            {code === 'ARS' ? 'Deuda en pesos' : 'Deuda en dólares'}
          </button>
        ))}
      </div>
      {debtCurrency === 'USD' && (
        <div className="chips" role="group" aria-label="Pagué en">
          {(['USD', 'ARS'] as const).map((code) => (
            <button
              key={code}
              type="button"
              className="chip"
              aria-pressed={paidIn === code}
              onClick={() => { touch(); setPaidIn(code); }}
            >
              {code === 'USD' ? 'Pagué en dólares' : 'Pagué en pesos'}
            </button>
          ))}
        </div>
      )}
      {remaining > 0 && (
        <div className="chips" role="group" aria-label="Cuánto pagaste">
          <button
            type="button"
            className="chip"
            aria-pressed={payAll}
            onClick={() => { touch(); setOtherAmount(false); }}
          >
            Pago total: {formatMoney({ amountMinor: remaining, currency: debtCurrency })}
          </button>
          <button
            type="button"
            className="chip"
            aria-pressed={!payAll}
            onClick={() => { touch(); setOtherAmount(true); }}
          >
            Otro monto
          </button>
        </div>
      )}
      {!payAll && (
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder={inPesos || debtCurrency === 'ARS' ? 'Pesos pagados' : 'Dólares pagados'}
          aria-label={inPesos || debtCurrency === 'ARS' ? 'Pesos pagados' : 'Dólares pagados'}
          value={amountText}
          onChange={(event) => { touch(); setAmountText(event.target.value); }}
        />
      )}
      {inPesos && (
        <>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Cotización (pesos por dólar)"
            aria-label="Cotización"
            value={rateText}
            onChange={(event) => { touch(); setRateText(event.target.value); }}
          />
          <div className="chips" role="group" aria-label="Tipo de dólar">
            {DOLLAR_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                className="chip"
                aria-pressed={dollarType === type}
                onClick={() => { touch(); setDollarType(type); }}
              >
                {DOLLAR_LABELS[type]}
              </button>
            ))}
          </div>
          <p className="hint">
            {payAll
              ? totalArs === null
                ? 'Escribí la cotización para ver cuántos pesos son.'
                : `= ${formatMoney({ amountMinor: totalArs, currency: 'ARS' })} pagados`
              : cancelled === null
                ? 'Escribí los pesos y la cotización para ver los dólares cancelados.'
                : `= ${formatMoney({ amountMinor: cancelled, currency: 'USD' })} cancelados`}
          </p>
        </>
      )}
      <label className="field">
        Fecha del pago
        <input
          type="date"
          aria-label="Fecha del pago"
          value={dateText === '' ? todayIn(new Date()) : dateText}
          onChange={(event) => { touch(); setDateText(isLocalDate(event.target.value) ? event.target.value : ''); }}
        />
      </label>
      {formError !== null && (
        <p className="error" role="alert">
          {formError}
        </p>
      )}
      <ErrorLine guard={guard} target={payTarget} />
      <div className="card-actions">
        <button type="submit" disabled={busy}>
          Guardar pago
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

/** Una línea por moneda: "Debés · Pagado · Saldo", "A favor" o "Pagado". */
function BalanceLine({ currency, debt, paid }: { readonly currency: Currency; readonly debt: number; readonly paid: number }) {
  const balance = debt - paid;
  if (paid === 0) return <p>{formatMoney({ amountMinor: debt, currency })}</p>;
  const owed = `Debés ${formatMoney({ amountMinor: debt, currency })}`;
  if (balance === 0) {
    return (
      <p>
        {owed} · <strong>Pagado</strong>
      </p>
    );
  }
  return (
    <p>
      {owed} · Pagado {formatMoney({ amountMinor: paid, currency })} ·{' '}
      {balance > 0 ? (
        <strong>Saldo {formatMoney({ amountMinor: balance, currency })}</strong>
      ) : (
        <strong>A favor {formatMoney({ amountMinor: -balance, currency })}</strong>
      )}
    </p>
  );
}

function paymentText(payment: CardPayment): string {
  const applied = formatMoney({ amountMinor: payment.appliedMinor, currency: payment.debtCurrency });
  const conversion = payment.conversion;
  if (conversion === undefined) return applied;
  const paid = formatMoney({ amountMinor: conversion.paidArsMinor, currency: 'ARS' });
  const rate = formatMoney({ amountMinor: conversion.rateMinor, currency: 'ARS' });
  return `${applied} (pagaste ${paid} a ${rate}, ${DOLLAR_LABELS[conversion.dollarType]})`;
}

function StatementBlock({ title, card, period, transactions, categories, payments, store, guard }: StatementBlockProps) {
  const { busy, run, clearError } = guard;
  const target = `${card.id}:${period}`;
  const [editing, setEditing] = useState(false);
  const [closingText, setClosingText] = useState('');
  const [dueText, setDueText] = useState('');
  const [showDetail, setShowDetail] = useState(false);
  const [paying, setPaying] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);

  const closing = closingOf(card, period);
  const due = dueOf(card, period);
  const override = card.overrides.find((item) => item.period === period);
  const corrected = override !== undefined;
  const balance = useMemo(() => {
    try {
      return statementBalance(card, transactions, payments, period);
    } catch {
      return null; // desborde: se muestra "Total no disponible"
    }
  }, [card, transactions, payments, period]);
  const own = useMemo(
    () =>
      payments
        .filter((payment) => payment.cardId === card.id && payment.statement === period)
        .sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date < b.date ? -1 : 1)),
    [payments, card.id, period],
  );
  const nextPeriod = shiftMonth(period, 1);
  const ownPaid = isStatementLocked(payments, card.id, period);
  const locked = ownPaid || (nextPeriod !== null && isStatementLocked(payments, card.id, nextPeriod));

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
    if (store === null) return;
    const ok = await run(target, () => store.setStatementDates(card.id, period, closingText, dueText));
    if (ok) setEditing(false);
  }

  async function clear(): Promise<void> {
    if (store === null) return;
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
      {(override?.minimumPaymentMinor !== undefined || override?.minimumPaymentUsdMinor !== undefined) && (
        <p className="hint">
          Pago mínimo: {minimumAmounts(override.minimumPaymentMinor, override.minimumPaymentUsdMinor)}
        </p>
      )}
      {balance === null ? (
        <p>Total no disponible</p>
      ) : (
        <>
          <BalanceLine currency="ARS" debt={balance.debt.ARS} paid={balance.paid.ARS} />
          {(balance.debt.USD !== 0 || balance.paid.USD !== 0) && (
            <BalanceLine currency="USD" debt={balance.debt.USD} paid={balance.paid.USD} />
          )}
        </>
      )}
      {own.length > 0 && (
        <ul className="payment-list">
          {own.map((payment) => (
            <li key={payment.id}>
              <span className="payment-main">
                <span>{paymentText(payment)}</span>
                <span className="hint">Pago del {formatDayLabel(payment.date)}</span>
              </span>
              {store === null ? null : confirmingDelete === payment.id ? (
                <span className="payment-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void run(target, () => store.deletePayment(payment.id), paymentErrorMessage).then(() => {
                        setConfirmingDelete(null);
                      });
                    }}
                  >
                    Sí, borrar
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => { setConfirmingDelete(null); }}
                  >
                    No
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => { setConfirmingDelete(payment.id); }}
                >
                  Borrar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {store === null ? null : paying ? (
        <PaymentForm
          card={card}
          period={period}
          target={target}
          balance={balance === null ? null : balance.balance}
          store={store}
          guard={guard}
          onClose={() => { setPaying(false); }}
        />
      ) : (
        <div className="card-actions">
          <button type="button" onClick={() => { setPaying(true); }}>
            Registrar pago
          </button>
        </div>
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
                      <span className="charge-name">
                        <CategoryIcon icon={category?.icon ?? null} size="sm" />
                        {category === undefined ? 'Categoría desconocida' : category.name}
                      </span>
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
      {locked && store !== null && (
        <p className="hint" id={`lock-${target}`}>
          <Icon name="lock" className="icon-inline" />
          {ownPaid ? 'Fechas fijas: tiene pagos' : 'Fechas fijas: el resumen siguiente tiene pagos'}
        </p>
      )}
      {store === null ? null : editing && !locked ? (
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
          <button
            type="button"
            className="secondary"
            disabled={locked}
            aria-describedby={locked ? `lock-${target}` : undefined}
            onClick={startEditing}
          >
            Corregir fechas
          </button>
        </div>
      )}
    </div>
  );
}

function amountsText(amounts: Record<Currency, number>): string {
  const parts = [formatMoney({ amountMinor: amounts.ARS, currency: 'ARS' })];
  if (amounts.USD !== 0) parts.push(formatMoney({ amountMinor: amounts.USD, currency: 'USD' }));
  return parts.join(' + ');
}

const STATUS_CLASS: Record<StatementStatus, string> = {
  next: 'status-neutral',
  open: 'status-accent',
  overdue: 'status-danger',
  unpaid: 'status-warning',
  paid: 'status-success',
  empty: 'status-neutral',
};

interface CardOverviewProps {
  readonly card: Card;
  readonly open: YearMonth;
  readonly transactions: readonly Transaction[];
  readonly categories: readonly Category[];
  readonly payments: readonly CardPayment[];
  readonly store: VaultStore | null;
  readonly guard: Guard;
  readonly pending: Record<Currency, number> | null;
}

/**
 * Arriba, "A pagar": el resumen cerrado más viejo con saldo (o el que está en curso), con el total,
 * el mínimo y un solo botón para pagar. Abajo, la lista de resúmenes con su estado; al tocar uno se
 * abre su detalle (consumos, pagos y fechas).
 */
function CardOverview({ card, open, transactions, categories, payments, store, guard, pending }: CardOverviewProps) {
  const today = todayIn(new Date());
  const [expanded, setExpanded] = useState<YearMonth | null>(null);
  const [paying, setPaying] = useState(false);

  const summaries = useMemo((): StatementSummary[] => {
    const periods = [shiftMonth(open, 1), open, shiftMonth(open, -1), shiftMonth(open, -2)].filter(
      (period): period is YearMonth => period !== null,
    );
    return periods.map((period) => {
      try {
        const balance = statementBalance(card, transactions, payments, period);
        return { period, due: dueOf(card, period), debt: balance.debt, balance: balance.balance };
      } catch {
        return { period, due: dueOf(card, period), debt: null, balance: null }; // desborde
      }
    });
  }, [card, transactions, payments, open]);

  const toPay = periodToPay(summaries, open);
  const hero = summaries.find((summary) => summary.period === toPay);
  const heroStatus = hero === undefined ? 'open' : statementStatus(hero, open, today);
  const heroOverride = card.overrides.find((item) => item.period === toPay);
  const heroMinimum =
    hero === undefined || hero.debt === null || hero.balance === null
      ? null
      : pendingMinimum(heroOverride, hero.debt, hero.balance);
  const target = `${card.id}:${toPay}`;

  return (
    <>
      {hero !== undefined && (
        <div className="to-pay">
          <div className="to-pay-head">
            <span className="hint">
              {heroStatus === 'open' ? 'En curso' : 'A pagar'} · {formatMonthLabel(toPay)}
            </span>
            {hero.due !== null && (
              <span className={`status-pill ${STATUS_CLASS[heroStatus]}`}>
                {heroStatus === 'overdue' ? 'Venció' : 'Vence'} {formatDayLabel(hero.due)}
              </span>
            )}
          </div>
          <p className="to-pay-amount">{hero.balance === null ? 'Total no disponible' : amountsText(hero.balance)}</p>
          {heroMinimum !== null && <p className="hint">{pendingMinimumText(heroMinimum)}</p>}
          {heroStatus === 'open' && <p className="hint">No hay resúmenes cerrados sin pagar.</p>}
          {store === null ? null : paying ? (
            <PaymentForm
              card={card}
              period={toPay}
              target={target}
              balance={hero.balance}
              store={store}
              guard={guard}
              onClose={() => { setPaying(false); }}
            />
          ) : (
            heroStatus !== 'open' && (
              <div className="card-actions">
                <button type="button" onClick={() => { setPaying(true); }}>
                  Registrar pago
                </button>
              </div>
            )
          )}
          <ErrorLine guard={guard} target={target} />
        </div>
      )}

      <ul className="statement-list">
        {summaries.map((summary) => {
          const status = statementStatus(summary, open, today);
          const isOpen = expanded === summary.period;
          return (
            <li key={summary.period}>
              <button
                type="button"
                className="statement-row"
                aria-expanded={isOpen}
                onClick={() => { setExpanded(isOpen ? null : summary.period); }}
              >
                <span className="statement-row-main">
                  <span>{formatMonthLabel(summary.period)}</span>
                  <span className="hint">
                    {summary.due === null ? 'sin vencimiento' : `vence ${formatDayLabel(summary.due)}`}
                  </span>
                </span>
                <span className="statement-row-side">
                  <span>{summary.debt === null ? '—' : amountsText(summary.debt)}</span>
                  <span className={`status-pill ${STATUS_CLASS[status]}`}>{STATUS_LABELS[status]}</span>
                </span>
              </button>
              {isOpen && (
                <StatementBlock
                  title="Detalle"
                  card={card}
                  period={summary.period}
                  transactions={transactions}
                  categories={categories}
                  payments={payments}
                  store={store}
                  guard={guard}
                />
              )}
            </li>
          );
        })}
      </ul>

      {pending !== null && (pending.ARS !== 0 || pending.USD !== 0) && (
        <p className="hint">
          Cuotas y compras que van a resúmenes siguientes: {amountsText(pending)}
        </p>
      )}
    </>
  );
}

interface CardPanelProps {
  readonly card: Card;
  readonly transactions: readonly Transaction[];
  readonly categories: readonly Category[];
  readonly payments: readonly CardPayment[];
  readonly store: VaultStore | null;
  readonly guard: Guard;
}

function CardPanel({ card, transactions, categories, payments, store, guard }: CardPanelProps) {
  const { busy, run, clearError } = guard;
  const [editing, setEditing] = useState(false);
  const [nameText, setNameText] = useState('');
  const [closingDayText, setClosingDayText] = useState('');
  const [dueDayText, setDueDayText] = useState('');
  const [confirming, setConfirming] = useState<'archive' | 'delete' | null>(null);

  const open = statementFor(card, todayIn(new Date()));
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
    if (store === null) return;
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
    if (store === null) return;
    await run(card.id, () => (action === 'archive' ? store.archiveCard(card.id) : store.deleteCard(card.id)));
    setConfirming(null);
  }

  return (
    <section className="card-panel" id={dueTargetId('card', card.id)} tabIndex={-1}>
      <h2>
        <IconBadge name="credit-card" /> {card.name}
      </h2>
      <p className="hint">
        cierra ~día {String(card.closingDay)} · vence ~día {String(card.dueDay)}
      </p>

      {open === null ? (
        <p className="hint">Sin resumen abierto.</p>
      ) : (
        <CardOverview
          card={card}
          open={open}
          transactions={transactions}
          categories={categories}
          payments={payments}
          store={store}
          guard={guard}
          pending={pending}
        />
      )}

      <ErrorLine guard={guard} target={card.id} />

      {store === null ? null : editing ? (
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
        <details className="card-options">
          <summary>Opciones de la tarjeta</summary>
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
        </details>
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

export function CardsScreen({ snapshot, store, onBack, onOpenRecurring, onOpenImport, showHeading = true }: CardsScreenProps) {
  const guard = useGuardedRun();
  const cards = useMemo(() => orderCards(snapshot.cards), [snapshot.cards]);

  return (
    <main className="cards-screen">
      {/* Sin título a la vista tampoco va el <header>: vacío, ocuparía una fila de la grilla. */}
      {onBack === undefined && !showHeading ? (
        <h1 className="visually-hidden">Tarjetas y créditos</h1>
      ) : (
        <header className="home-header">
          {onBack !== undefined && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                onBack();
              }}
            >
              <Icon name="chevron-left" /> Volver
            </button>
          )}
          <h1 className={showHeading ? undefined : 'visually-hidden'}>Tarjetas y créditos</h1>
        </header>
      )}
      <DuesList snapshot={snapshot} interactive={store !== null} onOpenRecurring={onOpenRecurring} />
      {cards.length === 0 && <p className="hint">Todavía no cargaste ninguna tarjeta.</p>}
      {cards.map((card) => (
        <CardPanel
          key={card.id}
          card={card}
          transactions={snapshot.transactions}
          categories={snapshot.categories}
          payments={snapshot.cardPayments}
          store={store}
          guard={guard}
        />
      ))}
      {store !== null && <NewCardForm store={store} guard={guard} />}
      {store !== null && onOpenImport !== undefined && (
        <div className="card-from-statement">
          <p className="hint">¿Tenés el resumen de la Visa de Galicia en PDF? La tarjeta se crea con sus datos.</p>
          <button type="button" className="secondary" onClick={onOpenImport}>
            Agregar con el resumen
          </button>
        </div>
      )}
      <CreditsSection snapshot={snapshot} store={store} />
    </main>
  );
}
