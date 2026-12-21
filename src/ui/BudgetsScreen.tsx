import { useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  AmountParseError,
  CURRENCIES,
  budgetLines,
  categoryLimitsSum,
  formatAmountInput,
  formatMonthLabel,
  limitFor,
  monthOf,
  parseAmountInput,
  shiftMonth,
  todayIn,
} from '../domain';
import type { Budget, BudgetLevel, BudgetLine, BudgetScope, Currency, YearMonth } from '../domain';
import {
  amountsText,
  budgetMoney,
  installmentsText,
  monthName,
  otherCurrencyText,
  overTotalText,
  scopeName,
  statusText,
} from './budget-text';
import { budgetErrorMessage, draftErrorMessage } from './error-messages';
import { CategoryIcon, Icon, IconBadge } from './icons';

interface BudgetsScreenProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly onBack: () => void;
}

/** Una tarea del store con su mensaje de éxito. Los errores se muestran con `budgetErrorMessage`. */
type Run = (task: () => Promise<string>) => Promise<void>;

/** Barra fina con SVG: el ancho va en un atributo, porque la CSP no permite estilos inline. */
function Bar({ percent, level }: { readonly percent: number; readonly level: BudgetLevel }) {
  const width = Math.min(100, Math.max(0, percent));
  return (
    <svg
      className={`summary-bar budget-bar budget-bar-${level}`}
      viewBox="0 0 100 4"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="summary-bar-track" x="0" y="0" width="100" height="4" rx="2" />
      <rect className="summary-bar-fill" x="0" y="0" width={width} height="4" rx="2" />
    </svg>
  );
}

/** "Diciembre". */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Lee un monto del formulario; `null` y el error si no es válido. */
function readAmount(text: string, setError: (message: string) => void): number | null {
  try {
    return parseAmountInput(text);
  } catch (e) {
    if (e instanceof AmountParseError) {
      setError(draftErrorMessage({ field: 'amount', reason: e.reason }));
      return null;
    }
    throw e;
  }
}

/** Los presupuestos por categoría (docs/PLAN-F10.md). Se abre desde Cargar, como Objetivos. */
export function BudgetsScreen({ snapshot, store, onBack }: BudgetsScreenProps) {
  const currentMonth = monthOf(todayIn(new Date()));
  const [month, setMonth] = useState<YearMonth>(currentMonth);
  const [adding, setAdding] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const lines = useMemo((): BudgetLine[] | null => {
    try {
      return budgetLines(month, snapshot.budgets, snapshot.transactions, snapshot.cards, snapshot.categories);
    } catch (e) {
      if (e instanceof RangeError) return null;
      throw e;
    }
  }, [month, snapshot.budgets, snapshot.transactions, snapshot.cards, snapshot.categories]);

  const overTotal = useMemo(() => {
    const result: string[] = [];
    for (const currency of CURRENCIES) {
      const total = snapshot.budgets.find((b) => b.currency === currency && b.scope.kind === 'total');
      const totalLimit = total === undefined ? null : limitFor(total, month);
      if (totalLimit === null) continue;
      try {
        const sum = categoryLimitsSum(snapshot.budgets, currency, month);
        if (sum > totalLimit) result.push(overTotalText(sum, currency));
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
      }
    }
    return result;
  }, [snapshot.budgets, month]);

  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const editable = month >= currentMonth;

  const run: Run = async (task) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      setStatus(await task());
    } catch (e) {
      setError(budgetErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <main className="budgets-screen">
      <header className="home-header">
        <h1>Presupuestos</h1>
        <button type="button" className="secondary" onClick={onBack}>
          Volver a Cargar
        </button>
      </header>

      <div className="month-nav">
        <button
          type="button"
          className="secondary month-step"
          aria-label="Mes anterior"
          disabled={prev === null}
          onClick={() => {
            if (prev !== null) setMonth(prev);
          }}
        >
          <Icon name="chevron-left" />
        </button>
        <h2>{formatMonthLabel(month)}</h2>
        <button
          type="button"
          className="secondary month-step"
          aria-label="Mes siguiente"
          disabled={next === null}
          onClick={() => {
            if (next !== null) setMonth(next);
          }}
        >
          <Icon name="chevron-right" />
        </button>
      </div>
      {month !== currentMonth && (
        <div className="summary-today">
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setMonth(currentMonth);
            }}
          >
            Ir a {formatMonthLabel(currentMonth)}
          </button>
        </div>
      )}
      {month === currentMonth && <p className="hint">{capitalized(monthName(month))} va hasta hoy.</p>}
      <p className="hint">Cuenta como el Resumen: las compras con tarjeta, en el mes de su resumen.</p>
      {!editable && <p className="hint">Es un mes pasado: se ve con los topes que tenía.</p>}

      <p className="status" aria-live="polite">
        {status}
      </p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {lines === null ? (
        <p className="hint">No disponible: los montos de este mes se salen de lo que la app puede sumar.</p>
      ) : (
        <>
          {snapshot.budgets.length === 0 && !adding && (
            <p className="hint">
              Todavía no tenés presupuestos. Poné cuánto querés gastar por mes en una categoría y te aviso cuando te
              acerques.
            </p>
          )}
          {snapshot.budgets.length > 0 && lines.length === 0 && (
            <p className="hint">Sin topes en {formatMonthLabel(month)}.</p>
          )}
          {overTotal.map((text) => (
            <p key={text} className="warning budget-over-total">
              {text}
            </p>
          ))}
          {lines.map((line) => (
            <BudgetCard
              key={line.budget.id}
              line={line}
              snapshot={snapshot}
              store={store}
              editable={editable}
              currentMonth={currentMonth}
              busy={busy}
              run={run}
              onSaved={(message) => {
                setError(null);
                setStatus(message);
              }}
            />
          ))}
        </>
      )}

      {adding ? (
        <NewBudgetForm
          snapshot={snapshot}
          store={store}
          currentMonth={currentMonth}
          onDone={(message) => {
            setAdding(false);
            setError(null);
            setStatus(message);
          }}
          onCancel={() => {
            setAdding(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="budget-new"
          onClick={() => {
            setAdding(true);
            setStatus(null);
            setError(null);
          }}
        >
          Poner un tope
        </button>
      )}
    </main>
  );
}

interface BudgetCardProps {
  readonly line: BudgetLine;
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly editable: boolean;
  readonly currentMonth: YearMonth;
  readonly busy: boolean;
  readonly run: Run;
  readonly onSaved: (message: string) => void;
}

function BudgetCard({ line, snapshot, store, editable, currentMonth, busy, run, onSaved }: BudgetCardProps) {
  const [panel, setPanel] = useState<'amount' | 'delete' | null>(null);
  const budget = line.budget;
  const name = scopeName(budget, snapshot.categories);
  const scope = budget.scope;
  const category =
    scope.kind === 'category' ? snapshot.categories.find((candidate) => candidate.id === scope.categoryId) : undefined;
  const extras = [installmentsText(line), otherCurrencyText(line)].filter((text): text is string => text !== null);
  const label = `${name}${budget.currency === 'USD' ? ' (dólares)' : ''}`;

  return (
    <section className={`card-panel budget-card budget-${line.level}`} aria-label={label}>
      <div className="budget-title">
        {scope.kind === 'total' ? <IconBadge name="wallet" size="sm" /> : <CategoryIcon icon={category?.icon ?? null} size="sm" />}
        <h2 className="budget-name">{label}</h2>
      </div>
      <p className="budget-amounts">{amountsText(line)}</p>
      <Bar percent={line.percent} level={line.level} />
      <p className={`budget-status budget-status-${line.level}`}>
        {line.level !== 'ok' && <Icon name="triangle-alert" />}
        <span>{statusText(line)}</span>
      </p>
      {extras.map((text) => (
        <p key={text} className="hint budget-extra">
          {text}
        </p>
      ))}

      {editable && panel === 'amount' && (
        <AmountForm
          budget={budget}
          name={name}
          store={store}
          currentMonth={currentMonth}
          onDone={(message) => {
            setPanel(null);
            onSaved(message);
          }}
          onCancel={() => {
            setPanel(null);
          }}
        />
      )}
      {editable && panel === 'delete' && (
        <div className="card-actions">
          <span>Se borra el tope y su historia.</span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await store.deleteBudget(budget.id);
                return `Tope quitado: ${name}`;
              })
            }
          >
            Quitar
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              setPanel(null);
            }}
          >
            No
          </button>
        </div>
      )}
      {editable && panel === null && (
        <div className="card-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              setPanel('amount');
            }}
          >
            Cambiar tope
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              setPanel('delete');
            }}
          >
            Quitar
          </button>
        </div>
      )}
    </section>
  );
}

interface AmountFormProps {
  readonly budget: Budget;
  readonly name: string;
  readonly store: VaultStore;
  readonly currentMonth: YearMonth;
  readonly onDone: (message: string) => void;
  readonly onCancel: () => void;
}

function AmountForm({ budget, name, store, currentMonth, onDone, onCancel }: AmountFormProps) {
  const current = limitFor(budget, currentMonth);
  const [amountText, setAmountText] = useState(current === null ? '' : formatAmountInput(current));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  async function save(): Promise<void> {
    if (busyRef.current) return;
    setError(null);
    const amountMinor = readAmount(amountText, setError);
    if (amountMinor === null) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await store.setBudgetAmount(budget.id, amountMinor, new Date());
      onDone(`${name}: tope de ${budgetMoney(amountMinor, budget.currency)} desde ${formatMonthLabel(currentMonth)}`);
    } catch (e) {
      setError(budgetErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function onSubmit(event: SyntheticEvent): void {
    event.preventDefault();
    void save();
  }

  return (
    <form className="budget-form-inline" onSubmit={onSubmit}>
      <label className="field">
        Tope por mes ({budget.currency === 'USD' ? 'dólares' : 'pesos'})
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="Monto"
          value={amountText}
          onChange={(event) => {
            setAmountText(event.target.value);
          }}
        />
      </label>
      <p className="hint">Vale desde {formatMonthLabel(currentMonth)}. Los meses anteriores no cambian.</p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="card-actions">
        <button type="submit" disabled={busy}>
          Guardar
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

interface NewBudgetFormProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly currentMonth: YearMonth;
  readonly onDone: (message: string) => void;
  readonly onCancel: () => void;
}

const TOTAL = 'total';

function NewBudgetForm({ snapshot, store, currentMonth, onDone, onCancel }: NewBudgetFormProps) {
  const [currency, setCurrency] = useState<Currency>('ARS');
  const [choice, setChoice] = useState('');
  const [amountText, setAmountText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const taken = (scope: BudgetScope): boolean =>
    snapshot.budgets.some(
      (b) =>
        b.currency === currency &&
        (scope.kind === 'total'
          ? b.scope.kind === 'total'
          : b.scope.kind === 'category' && b.scope.categoryId === scope.categoryId),
    );
  const options = snapshot.categories
    .filter((c) => c.kind === 'expense' && !c.archived && !taken({ kind: 'category', categoryId: c.id }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const totalFree = !taken({ kind: 'total' });

  async function save(): Promise<void> {
    if (busyRef.current) return;
    setError(null);
    if (choice === '') {
      setError('Elegí una categoría o el total del mes.');
      return;
    }
    const amountMinor = readAmount(amountText, setError);
    if (amountMinor === null) return;
    const scope: BudgetScope = choice === TOTAL ? { kind: 'total' } : { kind: 'category', categoryId: choice };
    busyRef.current = true;
    setBusy(true);
    try {
      const saved = await store.createBudget({ scope, currency, amountMinor }, new Date());
      onDone(`${scopeName(saved, snapshot.categories)}: tope de ${budgetMoney(amountMinor, currency)} por mes`);
    } catch (e) {
      setError(budgetErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function onSubmit(event: SyntheticEvent): void {
    event.preventDefault();
    void save();
  }

  return (
    <form className="card-new budget-form" onSubmit={onSubmit}>
      <h2>Poner un tope</h2>
      <div className="kind-toggle" role="group" aria-label="Moneda">
        <button
          type="button"
          aria-pressed={currency === 'ARS'}
          onClick={() => {
            setCurrency('ARS');
            setChoice('');
          }}
        >
          Pesos
        </button>
        <button
          type="button"
          aria-pressed={currency === 'USD'}
          onClick={() => {
            setCurrency('USD');
            setChoice('');
          }}
        >
          Dólares
        </button>
      </div>
      <label className="field">
        Para qué
        <select
          value={choice}
          onChange={(event) => {
            setChoice(event.target.value);
          }}
        >
          <option value="">Elegí una categoría</option>
          {totalFree && <option value={TOTAL}>Total del mes</option>}
          {options.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Tope por mes ({currency === 'USD' ? 'dólares' : 'pesos'})
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="Monto"
          value={amountText}
          onChange={(event) => {
            setAmountText(event.target.value);
          }}
        />
      </label>
      <p className="hint">Vale desde {formatMonthLabel(currentMonth)} y se repite todos los meses.</p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="card-actions">
        <button type="submit" disabled={busy}>
          Guardar
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
