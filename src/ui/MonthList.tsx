import { useMemo } from 'react';
import type { VaultSnapshot } from '../app';
import { dayTotal, formatDayLabel, formatMonthLabel, formatMoney, monthView, shiftMonth } from '../domain';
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
import { dayHeading, dayTotalText } from './history-text';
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

export function categoryName(lookups: Lookups, categoryId: string): string {
  return lookups.categoryById.get(categoryId)?.name ?? 'Categoría desconocida';
}

interface TxRowProps {
  readonly row: MonthRow;
  /** En los resultados de búsqueda: sin "suma en". */
  readonly inSearch?: boolean;
  readonly lookups: Lookups;
  /** `null` en modo consulta (F8b): la fila no abre nada. */
  readonly onEdit: ((tx: Transaction) => void) | null;
}

/** Un movimiento. Tocarlo abre el editor, donde también se borra. En modo consulta, solo los datos. */
export function TxRow({ row, inSearch = false, lookups, onEdit }: TxRowProps) {
  const tx = row.transaction;
  const category = lookups.categoryById.get(tx.categoryId);
  const isIncome = category?.kind === 'income';
  const line = installmentsLine(row, !inSearch);
  // Todo span: dentro de un botón solo va contenido de frase.
  const content = (
    <>
      <CategoryIcon icon={category?.icon ?? null} />
      <span className="tx-main">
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
      </span>
      <span className={isIncome ? 'tx-amount income' : 'tx-amount'}>
        {isIncome ? '+' : ''}
        {money(tx.amountMinor, tx.currency)}
      </span>
    </>
  );
  return (
    <li className="tx-item">
      {onEdit === null ? (
        // Sin botón deshabilitado: atenuaría la fila.
        <div className="tx-row">{content}</div>
      ) : (
        <button
          type="button"
          className="tx-row tx-open"
          onClick={() => {
            onEdit(tx);
          }}
        >
          <span className="visually-hidden">Editar: </span>
          {content}
        </button>
      )}
    </li>
  );
}

interface DayBlockProps {
  readonly date: LocalDate;
  readonly today: LocalDate;
  readonly rows: readonly MonthRow[];
  /** Los gastos del día, ya formateados; sin esto, el encabezado va solo con la fecha. */
  readonly total?: string | null;
  readonly inSearch?: boolean;
  readonly lookups: Lookups;
  readonly onEdit: ((tx: Transaction) => void) | null;
}

export function DayBlock({ date, today, rows, total, inSearch = false, lookups, onEdit }: DayBlockProps) {
  return (
    <div className="day">
      <h3>
        <span>{dayHeading(date, today)}</span>
        {total !== null && total !== undefined && (
          <span className="day-total">
            <span className="visually-hidden">Gastos: </span>
            {total}
          </span>
        )}
      </h3>
      <ul>
        {rows.map((row) => (
          <TxRow key={row.transaction.id} row={row} inSearch={inSearch} lookups={lookups} onEdit={onEdit} />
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
  readonly today: LocalDate;
  readonly lookups: Lookups;
  /** `null` en modo consulta (F8b). */
  readonly onEdit: ((tx: Transaction) => void) | null;
}

export function MonthList({
  snapshot,
  month,
  onMonthChange,
  transactions,
  filterLabel,
  today,
  lookups,
  onEdit,
}: MonthListProps) {
  const data = useMemo((): { view: MonthView; dayTotals: ReadonlyMap<LocalDate, string | null> } | null => {
    try {
      const view = monthView(month, transactions, snapshot.cards, snapshot.categories);
      const dayTotals = new Map(
        view.days.map((day) => [day.date, dayTotalText(dayTotal(day.rows, snapshot.categories))]),
      );
      return { view, dayTotals };
    } catch {
      return null; // desborde: se muestra "Total no disponible"
    }
  }, [month, transactions, snapshot.cards, snapshot.categories]);
  const view = data?.view ?? null;

  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);

  function goTo(target: YearMonth | null): void {
    if (target === null) return;
    onMonthChange(target);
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
              today={today}
              rows={day.rows}
              total={data?.dayTotals.get(day.date) ?? null}
              lookups={lookups}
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
                    <li className="tx-item" key={`${tx.id}:${String(charge.number)}`}>
                      <div className="tx-row">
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
                      </div>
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
