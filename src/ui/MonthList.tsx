import { useMemo, useRef, useState } from 'react';
import type { VaultSnapshot, VaultStore } from '../app';
import { formatDayLabel, formatMonthLabel, formatMoney, monthOf, monthView, shiftMonth, todayIn } from '../domain';
import type { Card, Charge, Currency, MonthRow, MonthTotals, MonthView, YearMonth } from '../domain';
import { transactionErrorMessage } from './error-messages';
import { describeInstallments } from './installments-text';
import { CategoryIcon, Icon, IconBadge } from './icons';

interface MonthListProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
}

function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

function TotalsRow({ totals, currency }: { readonly totals: MonthTotals; readonly currency: Currency }) {
  return (
    <div className="totals-row">
      <div className="stat">
        <span className="stat-label">Gastos</span>
        <span className="stat-value">{money(totals.expense[currency], currency)}</span>
      </div>
      <div className="stat">
        <span className="stat-label">Ingresos</span>
        <span className="stat-value">{money(totals.income[currency], currency)}</span>
      </div>
    </div>
  );
}

/** 'dic 2026'. */
function shortMonth(period: YearMonth): string {
  return formatMonthLabel(period).replace(/^(\p{L}{3})\p{L}*/u, '$1');
}

function periodLabel(period: YearMonth | null): string {
  return period === null ? 'sin resumen' : formatMonthLabel(period);
}

/** Medio de pago de la fila. Nunca lanza: una referencia rota da un texto genérico. */
function sourceLabel(
  row: MonthRow,
  accountById: ReadonlyMap<string, { readonly name: string }>,
  cardById: ReadonlyMap<string, Card>,
): string {
  const source = row.transaction.source;
  if (source.kind === 'account') {
    return accountById.get(source.accountId)?.name ?? 'Cuenta desconocida';
  }
  const card = cardById.get(source.cardId);
  if (card === undefined) return 'Tarjeta desconocida';
  const first = row.charges[0]?.period ?? null;
  return `${card.name} · ${first === null ? 'sin resumen' : `resumen ${formatMonthLabel(first)}`}`;
}

/** Línea de cuotas y mes en el que suma, solo para compras con tarjeta. Nunca lanza. */
function installmentsLine(row: MonthRow): string | null {
  const first = row.charges[0];
  const last = row.charges[row.charges.length - 1];
  if (first === undefined || last === undefined) return null;
  const parts: string[] = [];
  if (row.charges.length > 1) {
    const text = describeInstallments(
      row.charges.map((charge) => charge.amountMinor),
      row.transaction.currency,
    );
    const range =
      first.period === null || last.period === null
        ? 'sin resumen'
        : `resumen ${shortMonth(first.period)} a ${shortMonth(last.period)}`;
    parts.push(`${text} · ${range}`);
  }
  if (row.thisMonth.length === 0) parts.push(`suma en ${periodLabel(first.period)}`);
  return parts.length === 0 ? null : parts.join(' · ');
}

function chargeLabel(charge: Charge): string {
  return charge.count > 1 ? `cuota ${String(charge.number)}/${String(charge.count)}` : 'un pago';
}

export function MonthList({ snapshot, store }: MonthListProps) {
  const [month, setMonth] = useState<YearMonth>(() => monthOf(todayIn(new Date())));
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deletingRef = useRef(false);

  const view = useMemo((): MonthView | null => {
    try {
      return monthView(month, snapshot.transactions, snapshot.cards, snapshot.categories);
    } catch {
      return null; // desborde: se muestra "Total no disponible"
    }
  }, [month, snapshot.transactions, snapshot.cards, snapshot.categories]);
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

  function categoryName(categoryId: string): string {
    const category = categoryById.get(categoryId);
    return category === undefined ? 'Categoría desconocida' : category.name;
  }

  return (
    <section className="month-list">
      <div className="month-nav">
        <button type="button" className="secondary month-step" aria-label="Mes anterior" disabled={prev === null} onClick={() => { goTo(prev); }}>
          <Icon name="chevron-left" />
        </button>
        <h2>{formatMonthLabel(month)}</h2>
        <button type="button" className="secondary month-step" aria-label="Mes siguiente" disabled={next === null} onClick={() => { goTo(next); }}>
          <Icon name="chevron-right" />
        </button>
      </div>

      <div className="totals">
        {view === null ? (
          <p>Total no disponible</p>
        ) : (
          <>
            <TotalsRow totals={view.totals} currency="ARS" />
            {view.hasUsd && <TotalsRow totals={view.totals} currency="USD" />}
            {view.totals.unclassified > 0 && (
              <p className="hint">
                {String(view.totals.unclassified)}{" "}
                {view.totals.unclassified === 1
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

      {view === null ? (
        <p className="hint">No se pudo armar la lista de {formatMonthLabel(month)}.</p>
      ) : (
        <>
          {view.isEmpty && <p className="hint">No hay movimientos en {formatMonthLabel(month)}.</p>}
          {view.days.map((day) => (
            <div className="day" key={day.date}>
              <h3>{formatDayLabel(day.date)}</h3>
              <ul>
                {day.rows.map((row) => {
                  const tx = row.transaction;
                  const category = categoryById.get(tx.categoryId);
                  const isIncome = category?.kind === 'income';
                  const line = installmentsLine(row);
                  return (
                    <li className="tx-row" key={tx.id}>
                      <CategoryIcon icon={category?.icon ?? null} />
                      <div className="tx-main">
                        <span className="tx-category">{categoryName(tx.categoryId)}</span>
                        {tx.note !== '' && <span className="tx-note">{tx.note}</span>}
                        <span className="hint">
                          {tx.source.kind === 'card' && cardById.has(tx.source.cardId) && (
                            <Icon name="credit-card" className="icon-inline" />
                          )}
                          {sourceLabel(row, accountById, cardById)}
                        </span>
                        {line !== null && <span className="tx-installments">{line}</span>}
                      </div>
                      <span className={isIncome ? 'tx-amount income' : 'tx-amount'}>
                        {isIncome ? '+' : ''}
                        {money(tx.amountMinor, tx.currency)}
                      </span>
                      {confirmingId === tx.id ? (
                        <div className="tx-actions confirming">
                          <span>
                            {row.charges.length > 1
                              ? `¿Borrar? Se borran las ${String(row.charges.length)} cuotas`
                              : '¿Borrar?'}
                          </span>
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
          ))}
          {view.otherCharges.length > 0 && (
            <div className="other-charges">
              <h3>Cuotas y cargos de otros meses</h3>
              <ul>
                {view.otherCharges.map((charge) => {
                  const tx = charge.transaction;
                  const cardId = tx.source.kind === 'card' ? tx.source.cardId : '';
                  const cardName = cardById.get(cardId)?.name ?? 'Tarjeta desconocida';
                  return (
                    <li className="tx-row" key={`${tx.id}:${String(charge.number)}`}>
                      <IconBadge name="credit-card" />
                      <div className="tx-main">
                        <span className="tx-category">
                          {cardName} · {chargeLabel(charge)}
                        </span>
                        <span className="hint">
                          {categoryName(tx.categoryId)} · compra del {formatDayLabel(tx.date)}
                        </span>
                      </div>
                      <span className="tx-amount">{money(charge.amountMinor, tx.currency)}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
