import { useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { orderAccounts, orderCards, orderCategories } from '../app';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  AmountParseError,
  formatAmountInput,
  formatDayLabel,
  isLocalDate,
  nextOccurrenceDate,
  parseAmountInput,
  ruleLabel,
  todayIn,
} from '../domain';
import type { CategoryKind, Currency, RecurringFrequency, RecurringRule, RuleInput, TransactionSource } from '../domain';
import { draftErrorMessage, recurringErrorMessage } from './error-messages';
import { MONTH_OPTIONS, blockedReason, money, scheduleText, sourceName } from './recurring-text';

interface RecurringScreenProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly onBack: () => void;
}

/** La lista de reglas y su formulario (docs/PLAN-F5.md, decisiones 6 y 7). Se abre desde Cargar. */
export function RecurringScreen({ snapshot, store, onBack }: RecurringScreenProps) {
  const [editing, setEditing] = useState<string | null>(null); // 'new' o el id de la regla
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const rules = [...snapshot.recurringRules].sort((a, b) =>
    ruleLabel(a, snapshot.categories).localeCompare(ruleLabel(b, snapshot.categories), 'es'),
  );

  async function run(task: () => Promise<string>): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      setStatus(await task());
      setConfirmingDelete(null);
    } catch (e) {
      setError(recurringErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function finishForm(message: string): void {
    setEditing(null);
    setStatus(message);
    window.scrollTo(0, 0);
  }

  const editingRule = editing !== null && editing !== 'new' ? rules.find((rule) => rule.id === editing) : undefined;

  return (
    <main className="recurring-screen">
      <header className="home-header">
        <h1>Recurrentes</h1>
        <button type="button" className="secondary" onClick={onBack}>
          Volver a Cargar
        </button>
      </header>
      <p className="hint">
        Cuando vence cada período, aparece arriba en Cargar para que lo confirmes. Nada se carga solo.
      </p>
      <p className="status" aria-live="polite">
        {status}
      </p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {editing === 'new' || editingRule !== undefined ? (
        <RuleForm
          key={editingRule?.id ?? 'new'}
          snapshot={snapshot}
          store={store}
          rule={editingRule}
          onDone={finishForm}
          onCancel={() => { setEditing(null); }}
        />
      ) : (
        <button type="button" className="recurring-new" onClick={() => { setEditing('new'); setStatus(null); }}>
          Nueva regla
        </button>
      )}

      {rules.length === 0 && editing === null && (
        <p className="hint">Todavía no tenés reglas. Por ejemplo: el alquiler, el sueldo o una suscripción.</p>
      )}

      {rules.map((rule) => {
        const next = nextOccurrenceDate(rule);
        const blocked = blockedReason(rule, snapshot);
        const label = ruleLabel(rule, snapshot.categories);
        return (
          <section key={rule.id} className="card-panel" aria-label={label}>
            <h2>{label}</h2>
            <p>
              {money(rule.template.amountMinor, rule.template.currency)} · {scheduleText(rule)}
            </p>
            <p className="hint">Con {sourceName(rule.template.source, snapshot)}</p>
            <p className="hint">{rule.paused ? 'Pausada' : next === null ? 'Sin próximos períodos' : `Próxima: ${formatDayLabel(next)}`}</p>
            {blocked !== null && <p className="hint">No se puede confirmar: {blocked}</p>}
            {confirmingDelete === rule.id ? (
              <div className="card-actions">
                <span>¿Borrar la regla? Lo ya cargado queda.</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(async () => {
                    await store.deleteRule(rule.id);
                    return `Borrada: ${label}`;
                  })}
                >
                  Borrar
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirmingDelete(null); }}>
                  No
                </button>
              </div>
            ) : (
              <div className="card-actions">
                <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(rule.id); setStatus(null); }}>
                  Editar
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void run(async () => {
                    if (rule.paused) {
                      await store.resumeRule(rule.id, new Date());
                      return `Reanudada: ${label}`;
                    }
                    await store.pauseRule(rule.id);
                    return `Pausada: ${label}`;
                  })}
                >
                  {rule.paused ? 'Reanudar' : 'Pausar'}
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirmingDelete(rule.id); }}>
                  Borrar
                </button>
              </div>
            )}
          </section>
        );
      })}
    </main>
  );
}

interface RuleFormProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  /** Sin regla, crea una nueva. */
  readonly rule: RecurringRule | undefined;
  readonly onDone: (message: string) => void;
  readonly onCancel: () => void;
}

function sameSource(a: TransactionSource | null, b: TransactionSource): boolean {
  if (a === null) return false;
  if (a.kind === 'account' && b.kind === 'account') return a.accountId === b.accountId;
  if (a.kind === 'card' && b.kind === 'card') return a.cardId === b.cardId;
  return false;
}

function RuleForm({ snapshot, store, rule, onDone, onCancel }: RuleFormProps) {
  const today = todayIn(new Date());
  const initialKind: CategoryKind =
    rule === undefined
      ? 'expense'
      : (snapshot.categories.find((c) => c.id === rule.template.categoryId)?.kind ?? 'expense');
  const [kind, setKind] = useState<CategoryKind>(initialKind);
  const [amountText, setAmountText] = useState(rule === undefined ? '' : formatAmountInput(rule.template.amountMinor));
  const [categoryId, setCategoryId] = useState(rule?.template.categoryId ?? '');
  const [source, setSource] = useState<TransactionSource | null>(rule?.template.source ?? null);
  const [cardCurrency, setCardCurrency] = useState<Currency>(rule?.template.currency ?? 'ARS');
  const [frequency, setFrequency] = useState<RecurringFrequency>(rule?.frequency ?? 'monthly');
  const [dayText, setDayText] = useState(String(rule?.day ?? parseInt(today.slice(8, 10), 10)));
  const [month, setMonth] = useState(rule?.month ?? parseInt(today.slice(5, 7), 10));
  const [startText, setStartText] = useState<string>(rule?.startDate ?? today);
  const [note, setNote] = useState(rule?.template.note ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const keepCategory = rule?.template.categoryId ?? null;
  const keepAccount = rule?.template.source.kind === 'account' ? rule.template.source.accountId : null;
  const keepCard = rule?.template.source.kind === 'card' ? rule.template.source.cardId : null;
  const categories = orderCategories(snapshot.categories, kind, keepCategory);
  const accounts = orderAccounts(snapshot.accounts, keepAccount);
  const cards = kind === 'expense' ? orderCards(snapshot.cards, keepCard) : [];

  function chooseKind(next: CategoryKind): void {
    if (next === kind) return;
    setKind(next);
    setCategoryId('');
    if (next === 'income' && source?.kind === 'card') setSource(null);
    setError(null);
  }

  function currencyOf(current: TransactionSource | null): Currency | null {
    if (current === null) return null;
    if (current.kind === 'card') return cardCurrency;
    return snapshot.accounts.find((account) => account.id === current.accountId)?.currency ?? null;
  }

  async function save(): Promise<void> {
    if (busyRef.current) return;
    setError(null);
    let amountMinor: number;
    try {
      amountMinor = parseAmountInput(amountText);
    } catch (e) {
      if (e instanceof AmountParseError) {
        setError(draftErrorMessage({ field: 'amount', reason: e.reason }));
        return;
      }
      throw e;
    }
    if (categoryId === '') {
      setError(draftErrorMessage({ field: 'category' }));
      return;
    }
    const currency = currencyOf(source);
    if (source === null || currency === null) {
      setError(draftErrorMessage({ field: 'source' }));
      return;
    }
    const day = /^[0-9]{1,2}$/.test(dayText.trim()) ? parseInt(dayText.trim(), 10) : 0;
    const input: RuleInput = {
      template: { amountMinor, currency, categoryId, note, source },
      frequency,
      day,
      ...(frequency === 'yearly' ? { month } : {}),
      startDate: isLocalDate(startText) ? startText : '',
    };
    busyRef.current = true;
    setBusy(true);
    try {
      const saved = rule === undefined ? await store.createRule(input, new Date()) : await store.updateRule(rule.id, input, new Date());
      onDone(`${rule === undefined ? 'Creada' : 'Guardada'}: ${ruleLabel(saved, snapshot.categories)}`);
    } catch (e) {
      setError(recurringErrorMessage(e));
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
    <form className="card-new recurring-form" onSubmit={onSubmit}>
      <h2>{rule === undefined ? 'Nueva regla' : 'Editar regla'}</h2>
      <div className="kind-toggle" role="group" aria-label="Tipo de movimiento">
        <button type="button" aria-pressed={kind === 'expense'} onClick={() => { chooseKind('expense'); }}>
          Gasto
        </button>
        <button type="button" aria-pressed={kind === 'income'} onClick={() => { chooseKind('income'); }}>
          Ingreso
        </button>
      </div>
      <label className="field">
        Monto
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="Monto"
          aria-label="Monto"
          value={amountText}
          onChange={(event) => { setAmountText(event.target.value); }}
        />
      </label>
      <label className="field">
        Nombre (opcional)
        <input
          type="text"
          autoComplete="off"
          placeholder="Por ejemplo, Alquiler"
          aria-label="Nombre"
          value={note}
          onChange={(event) => { setNote(event.target.value); }}
        />
      </label>
      <label className="field">
        Categoría
        <select value={categoryId} onChange={(event) => { setCategoryId(event.target.value); }}>
          <option value="">Elegí una categoría</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.icon} {category.name}
            </option>
          ))}
        </select>
      </label>
      <div className="chips" role="group" aria-label="Medio de pago">
        {accounts.map((account) => {
          const option: TransactionSource = { kind: 'account', accountId: account.id };
          return (
            <button key={account.id} type="button" className="chip" aria-pressed={sameSource(source, option)} onClick={() => { setSource(option); }}>
              {account.name}
            </button>
          );
        })}
        {cards.map((card) => {
          const option: TransactionSource = { kind: 'card', cardId: card.id, installments: 1 };
          return (
            <button key={card.id} type="button" className="chip" aria-pressed={sameSource(source, option)} onClick={() => { setSource(option); }}>
              {card.name}
            </button>
          );
        })}
      </div>
      {source?.kind === 'card' && (
        <div className="chips" role="group" aria-label="Moneda">
          {(['ARS', 'USD'] as const).map((code) => (
            <button key={code} type="button" className="chip" aria-pressed={cardCurrency === code} onClick={() => { setCardCurrency(code); }}>
              {code}
            </button>
          ))}
        </div>
      )}
      <div className="kind-toggle" role="group" aria-label="Frecuencia">
        <button type="button" aria-pressed={frequency === 'monthly'} disabled={rule !== undefined} onClick={() => { setFrequency('monthly'); }}>
          Todos los meses
        </button>
        <button type="button" aria-pressed={frequency === 'yearly'} disabled={rule !== undefined} onClick={() => { setFrequency('yearly'); }}>
          Todos los años
        </button>
      </div>
      <div className="field-row">
        <label className="field">
          Día
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            aria-label="Día"
            value={dayText}
            onChange={(event) => { setDayText(event.target.value); }}
          />
        </label>
        {frequency === 'yearly' && (
          <label className="field">
            Mes
            <select value={month} onChange={(event) => { setMonth(parseInt(event.target.value, 10)); }}>
              {MONTH_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p className="hint">Del 29 al 31, en los meses más cortos se usa el último día.</p>
      <label className="field">
        Desde
        <input type="date" aria-label="Desde" value={startText} onChange={(event) => { setStartText(event.target.value); }} />
      </label>
      <p className="hint">Puede ser hasta 12 meses atrás: los períodos vencidos aparecen para confirmar.</p>
      {rule !== undefined && <p className="hint">Los cambios valen para lo que viene: lo ya cargado no se toca.</p>}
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
