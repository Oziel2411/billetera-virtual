import { useRef, useState } from 'react';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  AmountParseError,
  dueOccurrences,
  formatAmountInput,
  formatDayLabel,
  isLocalDate,
  parseAmountInput,
  ruleLabel,
  similarTransactions,
  todayIn,
} from '../domain';
import type { Occurrence, RecurringRule } from '../domain';
import { draftErrorMessage, recurringErrorMessage } from './error-messages';
import { blockedReason, money, overdueText, sourceName } from './recurring-text';

interface RecurringDueProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
}

interface DueItem {
  readonly rule: RecurringRule;
  /** El período más viejo sin resolver: se resuelven en orden. */
  readonly first: Occurrence;
  readonly overdue: number;
}

/**
 * "Para confirmar": los períodos vencidos de las reglas (docs/PLAN-F5.md, decisiones 2 a 4 y 8b).
 * Lo vencido se calcula en cada render: abrir la app no escribe nada.
 */
export function RecurringDue({ snapshot, store }: RecurringDueProps) {
  const today = todayIn(new Date());
  const items: DueItem[] = [];
  for (const rule of snapshot.recurringRules) {
    const due = dueOccurrences(rule, today);
    const first = due[0];
    if (first !== undefined) items.push({ rule, first, overdue: due.length - 1 });
  }
  items.sort((a, b) => (a.first.date < b.first.date ? -1 : a.first.date > b.first.date ? 1 : 0));

  const [editingId, setEditingId] = useState<string | null>(null);
  const [amountText, setAmountText] = useState('');
  const [dateText, setDateText] = useState('');
  const [error, setError] = useState<{ readonly ruleId: string; readonly message: string } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  if (items.length === 0 && status === null) return null;

  async function run(ruleId: string, task: () => Promise<string>): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      setStatus(await task());
      setEditingId(null);
    } catch (e) {
      setError({ ruleId, message: e instanceof AmountParseError ? draftErrorMessage({ field: 'amount', reason: e.reason }) : recurringErrorMessage(e) });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function confirm(item: DueItem, custom: boolean): void {
    const { rule, first } = item;
    void run(rule.id, async () => {
      const amountMinor = custom ? parseAmountInput(amountText) : rule.template.amountMinor;
      const date = custom && isLocalDate(dateText) ? dateText : first.date;
      const tx = await store.confirmOccurrence(rule.id, first.period, { amountMinor, date, note: rule.template.note }, new Date());
      return `Cargado: ${ruleLabel(rule, snapshot.categories)} · ${money(tx.amountMinor, tx.currency)}`;
    });
  }

  function skip(item: DueItem): void {
    void run(item.rule.id, async () => {
      await store.skipOccurrence(item.rule.id, item.first.period, new Date());
      return `Salteado: ${ruleLabel(item.rule, snapshot.categories)} del ${formatDayLabel(item.first.date)}`;
    });
  }

  function skipOverdue(item: DueItem): void {
    void run(item.rule.id, async () => {
      await store.skipOverdue(item.rule.id, new Date());
      return `Salteados los atrasados de ${ruleLabel(item.rule, snapshot.categories)}`;
    });
  }

  function openCustom(item: DueItem): void {
    setEditingId(item.rule.id);
    setAmountText(formatAmountInput(item.rule.template.amountMinor));
    setDateText(item.first.date);
    setError(null);
    setStatus(null);
  }

  return (
    <section className="recurring-due" aria-label="Recurrentes para confirmar">
      {items.length > 0 && <h2>Para confirmar ({items.length})</h2>}
      <p className="status" aria-live="polite">
        {status}
      </p>
      <ul className="recurring-list">
        {items.map((item) => {
          const { rule, first } = item;
          const isIncome = snapshot.categories.find((c) => c.id === rule.template.categoryId)?.kind === 'income';
          const blocked = blockedReason(rule, snapshot);
          const similar = similarTransactions(rule, first.date, snapshot.transactions)[0];
          const editing = editingId === rule.id;
          return (
            <li key={rule.id} className="recurring-item">
              <div className="recurring-head">
                <div className="recurring-main">
                  <span className="tx-category">{ruleLabel(rule, snapshot.categories)}</span>
                  <span className="hint">
                    {formatDayLabel(first.date)} · {sourceName(rule.template.source, snapshot)}
                  </span>
                </div>
                <span className={isIncome ? 'tx-amount income' : 'tx-amount'}>
                  {isIncome ? '+' : ''}
                  {money(rule.template.amountMinor, rule.template.currency)}
                </span>
              </div>
              {item.overdue > 0 && <p className="hint">{overdueText(item.overdue)}</p>}
              {similar !== undefined && (
                <p className="recurring-similar">
                  Parece que ya está cargado: {money(similar.amountMinor, similar.currency)} el{' '}
                  {formatDayLabel(similar.date)}. Si es ese, salteá este.
                </p>
              )}
              {blocked !== null && <p className="hint">No se puede confirmar: {blocked} Editá la regla o salteá este.</p>}
              {editing ? (
                <div className="recurring-custom">
                  <label className="field">
                    Monto
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label="Monto"
                      value={amountText}
                      onChange={(event) => { setAmountText(event.target.value); }}
                    />
                  </label>
                  <label className="field">
                    Fecha
                    <input
                      type="date"
                      aria-label="Fecha"
                      value={dateText}
                      onChange={(event) => { setDateText(event.target.value); }}
                    />
                  </label>
                  <div className="card-actions">
                    <button type="button" className="secondary emphasis" disabled={busy} onClick={() => { confirm(item, true); }}>
                      Guardar
                    </button>
                    <button type="button" className="secondary" disabled={busy} onClick={() => { setEditingId(null); }}>
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                <div className="card-actions">
                  <button type="button" className="secondary emphasis" disabled={busy || blocked !== null} onClick={() => { confirm(item, false); }}>
                    Confirmar
                  </button>
                  <button type="button" className="secondary" disabled={busy || blocked !== null} onClick={() => { openCustom(item); }}>
                    Otro monto
                  </button>
                  <button type="button" className="secondary" disabled={busy} onClick={() => { skip(item); }}>
                    Saltear
                  </button>
                  {item.overdue > 0 && (
                    <button type="button" className="secondary" disabled={busy} onClick={() => { skipOverdue(item); }}>
                      Saltear los atrasados
                    </button>
                  )}
                </div>
              )}
              {error?.ruleId === rule.id && (
                <p className="error" role="alert">
                  {error.message}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
