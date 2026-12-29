import { useMemo } from 'react';
import { backupReminder } from '../app';
import type { useSession, VaultSnapshot, VaultStore } from '../app';
import {
  committedAfter,
  formatDayLabel,
  formatMonthLabel,
  formatMoney,
  monthOf,
  monthSummary,
  shiftMonth,
  todayIn,
  upcomingDues,
} from '../domain';
import type { Currency, LocalDate } from '../domain';
import { Bar } from './Bar';
import { BudgetBanner } from './BudgetBanner';
import { monthName } from './budget-text';
import { DuesBanner } from './DuesBanner';
import { dueAmountText, dueStateText } from './dues-text';
import { dayHeading } from './history-text';
import { CategoryIcon } from './icons';
import { categoryName, useLookups } from './MonthList';
import type { Module } from './navigation';
import { RecurringDue } from './RecurringDue';
import {
  balanceLabel,
  committedText,
  nextPayments,
  otherBalanceText,
  recentTransactions,
  splitMoney,
  startSummary,
} from './start-summary';
import type { StartBalance } from './start-summary';

interface StartScreenProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly persistence: ReturnType<typeof useSession>['persistence'];
  readonly onOpen: (target: Module) => void;
}

function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** El número grande, con su barra. */
function Balance({ balance }: { readonly balance: StartBalance }) {
  const amount = splitMoney(balance.amountMinor, balance.currency);
  return (
    <>
      <p className="start-label">{balanceLabel(balance)}</p>
      <p className="start-amount">
        {amount.whole}
        <span className="start-cents">{amount.cents}</span>
      </p>
      {balance.percent !== null && (
        <>
          <Bar percent={balance.percent} className="start-bar" />
          <p className="start-figures hint">
            <span>Gastaste {money(balance.expense, balance.currency)}</span>
            <span>de {money(balance.income, balance.currency)}</span>
          </p>
        </>
      )}
    </>
  );
}

function MonthBalance({ snapshot, today, onOpen }: Pick<StartScreenProps, 'snapshot' | 'onOpen'> & { readonly today: LocalDate }) {
  const month = monthOf(today);
  const { transactions, cards, categories } = snapshot;

  const summary = useMemo(() => {
    try {
      return startSummary(monthSummary(month, transactions, cards, categories));
    } catch {
      return null; // desborde: "Resumen no disponible"
    }
  }, [month, transactions, cards, categories]);

  const committed = useMemo(() => {
    try {
      return committedText(committedAfter(cards, transactions, month), shiftMonth(month, 1));
    } catch {
      return null; // desborde: no se muestra
    }
  }, [month, cards, transactions]);

  const spent = summary !== null && ((summary.main?.expense ?? 0) > 0 || (summary.other?.expense ?? 0) > 0);

  return (
    <section className="start-balance" aria-label="Este mes">
      {summary === null ? (
        <p className="hint">Resumen no disponible para {formatMonthLabel(month)}.</p>
      ) : summary.main === null ? (
        <p className="hint">Todavía no hay movimientos en {monthName(month)}. Tocá + para cargar uno.</p>
      ) : (
        <>
          <Balance balance={summary.main} />
          {summary.other !== null && <p className="start-other">{otherBalanceText(summary.other)}</p>}
        </>
      )}
      {committed !== null && <p className="hint">{committed}</p>}
      {spent && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            onOpen('summary');
          }}
        >
          Ver en qué se fue
        </button>
      )}
    </section>
  );
}

function NextPayments({ snapshot, today, onOpen }: Pick<StartScreenProps, 'snapshot' | 'onOpen'> & { readonly today: LocalDate }) {
  const { cards, transactions, cardPayments, recurringRules, categories, credits, dueNoticeDays } = snapshot;
  const items = useMemo(() => {
    try {
      const input = { cards, transactions, cardPayments, recurringRules, categories, credits };
      return nextPayments(upcomingDues(input, today, dueNoticeDays));
    } catch (e) {
      if (e instanceof RangeError) return null; // desborde
      throw e;
    }
  }, [today, cards, transactions, cardPayments, recurringRules, categories, credits, dueNoticeDays]);

  if (items !== null && items.length === 0) return null;
  return (
    <section className="start-section" aria-labelledby="start-payments-title">
      <div className="start-heading">
        <h2 id="start-payments-title" className="section-label">
          Próximos pagos
        </h2>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            onOpen('cards');
          }}
        >
          Ver todos<span className="visually-hidden"> los pagos</span>
        </button>
      </div>
      {items === null ? (
        <p className="hint">No disponible</p>
      ) : (
        <ul className="start-list">
          {items.map((item) => (
            <li key={`${item.kind}:${item.id}:${item.ref}`} className="start-payment">
              <span className="start-payment-main">
                <span>{item.label}</span>
                <span className="hint">
                  {formatDayLabel(item.date)}
                  {(item.state === 'today' || item.state === 'soon') && (
                    <span className="start-due-soon"> · {dueStateText(item)}</span>
                  )}
                </span>
              </span>
              <span className="start-payment-amount">{dueAmountText(item.amounts)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RecentList({ snapshot, today, onOpen }: Pick<StartScreenProps, 'snapshot' | 'onOpen'> & { readonly today: LocalDate }) {
  const lookups = useLookups(snapshot);
  const recent = useMemo(() => recentTransactions(snapshot.transactions, today), [snapshot.transactions, today]);

  if (recent.length === 0) return null;
  return (
    <section className="start-section" aria-labelledby="start-recent-title">
      <div className="start-heading">
        <h2 id="start-recent-title" className="section-label">
          Últimos movimientos
        </h2>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            onOpen('history');
          }}
        >
          Ver todos<span className="visually-hidden"> los movimientos</span>
        </button>
      </div>
      <ul className="start-list">
        {recent.map((tx) => {
          const category = lookups.categoryById.get(tx.categoryId);
          const isIncome = category?.kind === 'income';
          return (
            <li key={tx.id} className="tx-item">
              <div className="tx-row">
                <CategoryIcon icon={category?.icon ?? null} />
                <span className="tx-main">
                  <span className="tx-category">{categoryName(lookups, tx.categoryId)}</span>
                  <span className="hint">{dayHeading(tx.date, today)}</span>
                </span>
                <span className={isIncome ? 'tx-amount income' : 'tx-amount'}>
                  {isIncome ? '+' : ''}
                  {money(tx.amountMinor, tx.currency)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** La primera pantalla (docs/PLAN-R6.md, R6b): cuánto queda, qué hay que pagar y lo último. No escribe nada. */
export function StartScreen({ snapshot, store, persistence, onOpen }: StartScreenProps) {
  const today = todayIn(new Date());
  const reminder = backupReminder(snapshot.lastBackupOn, today);

  return (
    <main className="start-screen">
      <h1 className="visually-hidden">Inicio</h1>
      {persistence === 'denied' && (
        <p className="warning" role="alert">
          El navegador puede borrar los datos. Hacé backups.
        </p>
      )}
      {reminder === 'never' && (
        <div className="warning backup-reminder" role="status">
          <p>Todavía no hiciste ningún backup. Si el iPhone borra los datos, no hay forma de recuperarlos.</p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              onOpen('backup');
            }}
          >
            Hacer backup
          </button>
        </div>
      )}
      {/* Lo vencido y lo por confirmar, antes que Presupuestos (docs/PLAN-F11.md, D13). */}
      <DuesBanner
        snapshot={snapshot}
        onOpen={() => {
          onOpen('cards');
        }}
      />
      {/* F5: lo vencido de las reglas (docs/PLAN-F5.md, decisión 7). */}
      <RecurringDue snapshot={snapshot} store={store} />
      {/* F10: aviso si algún presupuesto del mes está cerca o pasado (docs/PLAN-F10.md, decisión 9). */}
      <BudgetBanner
        snapshot={snapshot}
        onOpen={() => {
          onOpen('budgets');
        }}
      />
      <MonthBalance snapshot={snapshot} today={today} onOpen={onOpen} />
      <NextPayments snapshot={snapshot} today={today} onOpen={onOpen} />
      <RecentList snapshot={snapshot} today={today} onOpen={onOpen} />
      {reminder === 'due' && snapshot.lastBackupOn !== null && (
        <p className="start-backup hint">
          Tu último backup es del {formatDayLabel(snapshot.lastBackupOn)}.
          <button
            type="button"
            className="link-button"
            onClick={() => {
              onOpen('backup');
            }}
          >
            Hacer uno
          </button>
        </p>
      )}
    </main>
  );
}
