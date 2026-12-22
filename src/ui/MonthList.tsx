import { useMemo, useRef, useState } from 'react';
import type { VaultSnapshot, VaultStore } from '../app';
import { formatDayLabel, formatMonthLabel, formatMoney, monthView, shiftMonth } from '../domain';
import type {
  Account,
  Card,
  Category,
  Charge,
  Currency,
  LocalDate,
  MonthRow,
  MonthTotals,
  MonthView,
  Transaction,
  YearMonth,
} from '../domain';
import { transactionErrorMessage } from './error-messages';
import { describeInstallments } from './installments-text';
import { CategoryIcon, Icon, IconBadge } from './icons';

function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** Los mapas por id que usan las filas. */
export interface Lookups {
  readonly categoryById: ReadonlyMap<string, Category>;
  readonly accountById: ReadonlyMap<string, Account>;
  readonly cardById: ReadonlyMap<string, Card>;
}

export function useLookups(snapshot: VaultSnapshot): Lookups {
  const categoryById = useMemo(
    () => new Map(snapshot.categories.map((category) => [category.id, category])),
    [snapshot.categories],
  );
  const accountById = useMemo(
    () => new Map(snapshot.accounts.map((account) => [account.id, account])),
    [snapshot.accounts],
  );
  const cardById = useMemo(() => new Map(snapshot.cards.map((card) => [card.id, card])), [snapshot.cards]);
  return { categoryById, accountById, cardById };
}

/** El borrado en dos pasos, con la guardia contra el doble toque. */
export interface RowDelete {
  readonly confirmingId: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly ask: (id: string) => void;
  readonly cancel: () => void;
  readonly remove: (id: string) => Promise<void>;
  /** Cancela la confirmación pendiente y borra el error. */
  readonly reset: () => void;
}

/** Con `store === null` (modo consulta) no hay qué borrar: `remove` no hace nada. */
export function useRowDelete(store: VaultStore | null): RowDelete {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deletingRef = useRef(false);

  async function remove(id: string): Promise<void> {
    if (store === null || deletingRef.current) return;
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

  return {
    confirmingId,
    busy,
    error,
    ask: (id) => {
      setConfirmingId(id);
      setError(null);
    },
    cancel: () => {
      setConfirmingId(null);
    },
    remove,
    reset: () => {
      setConfirmingId(null);
      setError(null);
    },
  };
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
function sourceLabel(row: MonthRow, lookups: Lookups): string {
  const source = row.transaction.source;
  if (source.kind === 'account') {
    return lookups.accountById.get(source.accountId)?.name ?? 'Cuenta desconocida';
  }
  const card = lookups.cardById.get(source.cardId);
  if (card === undefined) return 'Tarjeta desconocida';
  const first = row.charges[0]?.period ?? null;
  return `${card.name} · ${first === null ? 'sin resumen' : `resumen ${formatMonthLabel(first)}`}`;
}

/**
 * Línea de cuotas y mes en el que suma, solo para compras con tarjeta. En la búsqueda no hay un mes,
 * así que no se dice dónde suma (el medio de pago ya dice el resumen). Nunca lanza.
 */
function installmentsLine(row: MonthRow, withMonth: boolean): string | null {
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
  if (withMonth && row.thisMonth.length === 0) parts.push(`suma en ${periodLabel(first.period)}`);
  return parts.length === 0 ? null : parts.join(' · ');
}

function chargeLabel(charge: Charge): string {
  return charge.count > 1 ? `cuota ${String(charge.number)}/${String(charge.count)}` : 'un pago';
}

function categoryName(lookups: Lookups, categoryId: string): string {
  return lookups.categoryById.get(categoryId)?.name ?? 'Categoría desconocida';
}

interface TxRowProps {
  readonly row: MonthRow;
  /** En los resultados de búsqueda: sin "suma en". */
  readonly inSearch?: boolean;
  readonly lookups: Lookups;
  /** `null` en modo consulta (F8b): la fila va sin Editar ni Borrar. */
  readonly deleting: RowDelete | null;
  readonly onEdit: ((tx: Transaction) => void) | null;
}

/** Un movimiento, con Editar y Borrar (en dos pasos). En modo consulta, solo los datos. */
export function TxRow({ row, inSearch = false, lookups, deleting, onEdit }: TxRowProps) {
  const tx = row.transaction;
  const category = lookups.categoryById.get(tx.categoryId);
  const isIncome = category?.kind === 'income';
  const line = installmentsLine(row, !inSearch);
  const editable = deleting !== null && onEdit !== null;
  return (
    <li className={editable ? 'tx-row editable' : 'tx-row'}>
      <CategoryIcon icon={category?.icon ?? null} />
      <div className="tx-main">
        <span className="tx-category">{categoryName(lookups, tx.categoryId)}</span>
        {tx.note !== '' && <span className="tx-note">{tx.note}</span>}
        <span className="hint">
          {tx.source.kind === 'card' && lookups.cardById.has(tx.source.cardId) && (
            <Icon name="credit-card" className="icon-inline" />
          )}
          {sourceLabel(row, lookups)}
          {tx.recurringRuleId !== undefined && ' · Recurrente'}
          {tx.creditId !== undefined && ' · Cuota de un crédito'}
        </span>
        {line !== null && <span className="tx-installments">{line}</span>}
      </div>
      <span className={isIncome ? 'tx-amount income' : 'tx-amount'}>
        {isIncome ? '+' : ''}
        {money(tx.amountMinor, tx.currency)}
      </span>
      {deleting === null || onEdit === null ? null : deleting.confirmingId === tx.id ? (
        <div className="tx-actions confirming">
          <span>
            {row.charges.length > 1
              ? `¿Borrar? Se borran las ${String(row.charges.length)} cuotas`
              : tx.creditId !== undefined
                ? '¿Borrar? La cuota vuelve a quedar sin pagar'
                : '¿Borrar?'}
          </span>
          <button type="button" disabled={deleting.busy} onClick={() => void deleting.remove(tx.id)}>
            Sí
          </button>
          <button type="button" className="secondary" disabled={deleting.busy} onClick={deleting.cancel}>
            No
          </button>
        </div>
      ) : (
        <div className="tx-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              onEdit(tx);
            }}
          >
            Editar
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              deleting.ask(tx.id);
            }}
          >
            Borrar
          </button>
        </div>
      )}
    </li>
  );
}

interface DayBlockProps {
  readonly date: LocalDate;
  readonly rows: readonly MonthRow[];
  readonly inSearch?: boolean;
  readonly lookups: Lookups;
  readonly deleting: RowDelete | null;
  readonly onEdit: ((tx: Transaction) => void) | null;
}

export function DayBlock({ date, rows, inSearch = false, lookups, deleting, onEdit }: DayBlockProps) {
  return (
    <div className="day">
      <h3>{formatDayLabel(date)}</h3>
      <ul>
        {rows.map((row) => (
          <TxRow
            key={row.transaction.id}
            row={row}
            inSearch={inSearch}
            lookups={lookups}
            deleting={deleting}
            onEdit={onEdit}
          />
        ))}
      </ul>
    </div>
  );
}

interface MonthListProps {
  readonly snapshot: VaultSnapshot;
  readonly month: YearMonth;
  readonly onMonthChange: (month: YearMonth) => void;
  /** Los movimientos ya filtrados: la vista del mes (filas, cargos y totales) se arma con ellos. */
  readonly transactions: readonly Transaction[];
  /** Qué filtro hay, para los textos ("Visa"); `null` sin filtro. */
  readonly filterLabel: string | null;
  readonly lookups: Lookups;
  /** `null` en modo consulta (F8b). */
  readonly deleting: RowDelete | null;
  readonly onEdit: ((tx: Transaction) => void) | null;
}

export function MonthList({
  snapshot,
  month,
  onMonthChange,
  transactions,
  filterLabel,
  lookups,
  deleting,
  onEdit,
}: MonthListProps) {
  const view = useMemo((): MonthView | null => {
    try {
      return monthView(month, transactions, snapshot.cards, snapshot.categories);
    } catch {
      return null; // desborde: se muestra "Total no disponible"
    }
  }, [month, transactions, snapshot.cards, snapshot.categories]);

  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);

  function goTo(target: YearMonth | null): void {
    if (target === null) return;
    onMonthChange(target);
    deleting?.reset();
  }

  const label = formatMonthLabel(month);

  return (
    <section className="month-list">
      <div className="month-nav">
        <button type="button" className="secondary month-step" aria-label="Mes anterior" disabled={prev === null} onClick={() => { goTo(prev); }}>
          <Icon name="chevron-left" />
        </button>
        <h2>{label}</h2>
        <button type="button" className="secondary month-step" aria-label="Mes siguiente" disabled={next === null} onClick={() => { goTo(next); }}>
          <Icon name="chevron-right" />
        </button>
      </div>

      <div className="totals">
        {filterLabel !== null && <p className="hint filter-note">Filtrado: {filterLabel}</p>}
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

      {view === null ? (
        <p className="hint">No se pudo armar la lista de {label}.</p>
      ) : (
        <>
          {view.isEmpty && (
            <p className="hint">
              {filterLabel === null
                ? `No hay movimientos en ${label}.`
                : `No hay movimientos de ${filterLabel} en ${label}.`}
            </p>
          )}
          {view.days.map((day) => (
            <DayBlock
              key={day.date}
              date={day.date}
              rows={day.rows}
              lookups={lookups}
              deleting={deleting}
              onEdit={onEdit}
            />
          ))}
          {view.otherCharges.length > 0 && (
            <div className="other-charges">
              <h3>Cuotas y cargos de otros meses</h3>
              <ul>
                {view.otherCharges.map((charge) => {
                  const tx = charge.transaction;
                  const cardId = tx.source.kind === 'card' ? tx.source.cardId : '';
                  const cardName = lookups.cardById.get(cardId)?.name ?? 'Tarjeta desconocida';
                  return (
                    <li className="tx-row" key={`${tx.id}:${String(charge.number)}`}>
                      <IconBadge name="credit-card" />
                      <div className="tx-main">
                        <span className="tx-category">
                          {cardName} · {chargeLabel(charge)}
                        </span>
                        <span className="hint">
                          {categoryName(lookups, tx.categoryId)} · compra del {formatDayLabel(tx.date)}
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
