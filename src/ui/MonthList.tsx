import { useMemo, useRef, useState } from 'react';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  formatDayLabel,
  formatMonthLabel,
  formatMoney,
  groupByDay,
  monthOf,
  monthTotals,
  shiftMonth,
  statementFor,
  todayIn,
  transactionsOfMonth,
} from '../domain';
import type { Card, Currency, MonthTotals, Transaction, YearMonth } from '../domain';
import { transactionErrorMessage } from './error-messages';

interface MonthListProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
}

function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

function totalsLine(totals: MonthTotals, currency: Currency): string {
  return `Gastos ${money(totals.expense[currency], currency)} · Ingresos ${money(totals.income[currency], currency)}`;
}

/** Medio de pago de la fila. Nunca lanza: una referencia rota da un texto genérico. */
function sourceLabel(
  tx: Transaction,
  accountById: ReadonlyMap<string, { readonly name: string }>,
  cardById: ReadonlyMap<string, Card>,
): string {
  if (tx.source.kind === 'account') {
    return accountById.get(tx.source.accountId)?.name ?? 'Cuenta desconocida';
  }
  const card = cardById.get(tx.source.cardId);
  if (card === undefined) return 'Tarjeta desconocida';
  const period = statementFor(card, tx.date);
  return `💳 ${card.name} · ${period === null ? 'sin resumen' : `resumen ${formatMonthLabel(period)}`}`;
}

export function MonthList({ snapshot, store }: MonthListProps) {
  const [month, setMonth] = useState<YearMonth>(() => monthOf(todayIn(new Date())));
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deletingRef = useRef(false);

  const groups = useMemo(
    () => groupByDay(transactionsOfMonth(snapshot.transactions, month)),
    [snapshot.transactions, month],
  );
  const hasUsd = useMemo(
    () => groups.some((group) => group.transactions.some((tx) => tx.currency === 'USD')),
    [groups],
  );
  const totals = useMemo((): MonthTotals | null => {
    try {
      return monthTotals(
        groups.flatMap((group) => group.transactions),
        snapshot.categories,
      );
    } catch {
      return null; // desborde: se muestra "Total no disponible"
    }
  }, [groups, snapshot.categories]);
  const categoryById = useMemo(
    () => new Map(snapshot.categories.map((category) => [category.id, category])),
    [snapshot.categories],
  );
  const accountById = useMemo(
    () => new Map(snapshot.accounts.map((account) => [account.id, account])),
    [snapshot.accounts],
  );

  const cardById = useMemo(
    () => new Map(snapshot.cards.map((card) => [card.id, card])),
    [snapshot.cards],
  );

  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);

  function goTo(target: YearMonth | null): void {
    if (target === null) return;
    setMonth(target);
    setConfirmingId(null);
    setError(null);
  }

  async function remove(id: string): Promise<void> {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await store.deleteTransaction(id);
    } catch (e) {
      setError(transactionErrorMessage(e, 'delete'));
    } finally {
      setConfirmingId(null);
      deletingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="month-list">
      <div className="month-nav">
        <button type="button" className="secondary" aria-label="Mes anterior" disabled={prev === null} onClick={() => { goTo(prev); }}>
          ‹
        </button>
        <h2>{formatMonthLabel(month)}</h2>
        <button type="button" className="secondary" aria-label="Mes siguiente" disabled={next === null} onClick={() => { goTo(next); }}>
          ›
        </button>
      </div>

      <div className="totals">
        {totals === null ? (
          <p>Total no disponible</p>
        ) : (
          <>
            <p>{totalsLine(totals, 'ARS')}</p>
            {hasUsd && <p>{totalsLine(totals, 'USD')}</p>}
            {totals.unclassified > 0 && (
              <p className="hint">
                {String(totals.unclassified)}{" "}
                {totals.unclassified === 1
                  ? "movimiento sin categoría válida (no sumado)"
                  : "movimientos sin categoría válida (no sumados)"}
              </p>
            )}
          </>
        )}
      </div>

      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {groups.length === 0 ? (
        <p className="hint">No hay movimientos en {formatMonthLabel(month)}.</p>
      ) : (
        groups.map((group) => (
          <div className="day" key={group.date}>
            <h3>{formatDayLabel(group.date)}</h3>
            <ul>
              {group.transactions.map((tx) => {
                const category = categoryById.get(tx.categoryId);
                const isIncome = category?.kind === 'income';
                return (
                  <li className="tx-row" key={tx.id}>
                    <div className="tx-main">
                      <span className="tx-category">
                        {category === undefined ? '❔ Categoría desconocida' : `${category.icon} ${category.name}`}
                      </span>
                      {tx.note !== '' && <span className="tx-note">{tx.note}</span>}
                      <span className="hint">{sourceLabel(tx, accountById, cardById)}</span>
                    </div>
                    <span className={isIncome ? 'tx-amount income' : 'tx-amount'}>
                      {isIncome ? '+' : ''}
                      {money(tx.amountMinor, tx.currency)}
                    </span>
                    {confirmingId === tx.id ? (
                      <div className="tx-actions confirming">
                        <span>¿Borrar?</span>
                        <button type="button" disabled={busy} onClick={() => void remove(tx.id)}>
                          Sí
                        </button>
                        <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirmingId(null); }}>
                          No
                        </button>
                      </div>
                    ) : (
                      <div className="tx-actions">
                        <button type="button" className="secondary" onClick={() => { setConfirmingId(tx.id); }}>
                          Borrar
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
