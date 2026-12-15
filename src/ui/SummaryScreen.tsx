import { useMemo, useState } from 'react';
import type { VaultSnapshot } from '../app';
import {
  committedAfter,
  committedCurrencies,
  compareMonths,
  formatMonthLabel,
  formatMoney,
  monthOf,
  monthSummary,
  shiftMonth,
  summaryCurrencies,
  todayIn,
} from '../domain';
import type {
  Change,
  Committed,
  CommittedMonth,
  Currency,
  CurrencyComparison,
  CurrencySummary,
  MonthComparison,
  MonthSummary,
  SourceKey,
  SummaryView,
  YearMonth,
} from '../domain';
import { CategoryIcon, Icon, IconBadge } from './icons';
import { useLookups } from './MonthList';
import type { Lookups } from './MonthList';

interface SummaryScreenProps {
  readonly snapshot: VaultSnapshot;
  /** El mes en que abre. Por defecto, el de hoy; en la consulta, el del backup (F8b, decisión 6). */
  readonly initialMonth?: YearMonth;
}

/** Meses de deuda futura que se ven sin tocar "Ver los N meses". */
const COMMITTED_VISIBLE = 12;

function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** "34 %", "<1 %" o "—". Solo para mostrar. */
function percentText(percent: number | null): string {
  if (percent === null || !Number.isFinite(percent)) return '—';
  if (percent > 0 && percent < 0.5) return '<1 %';
  return `${String(Math.round(percent))} %`;
}

/** "nov". Los nombres de `formatMonthLabel` empiezan con la abreviatura de tres letras. */
function shortMonth(month: YearMonth): string {
  return formatMonthLabel(month).slice(0, 3);
}

/** "Diciembre". */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "ene 2027". */
function shortMonthYear(month: YearMonth): string {
  return `${shortMonth(month)} ${month.slice(0, 4)}`;
}

/**
 * "+15 %", "−8 %" o "igual". Si antes era 0 no hay porcentaje: va la diferencia en plata ("−$ 5.000,00"), que se
 * lee bien también cuando el ahorro pasa de 0 a negativo. Solo para mostrar.
 */
function variationText(change: Change, currency: Currency): string {
  if (change.delta === 0) return 'igual';
  const sign = change.delta > 0 ? '+' : '−';
  if (change.percent === null || !Number.isFinite(change.percent)) return `${sign}${money(Math.abs(change.delta), currency)}`;
  const abs = Math.abs(change.percent);
  if (abs < 0.5) return `${sign}<1 %`;
  return `${sign}${String(Math.round(abs))} %`;
}

/** "nov: $ 18.000,00 · +15 %". */
function changeText(change: Change, previousLabel: string, currency: Currency): string {
  return `${previousLabel}: ${money(change.previous, currency)} · ${variationText(change, currency)}`;
}

/** "nov: 22 % · 3 puntos más", "nov: —". */
function rateChangeText(previousRate: number | null, points: number | null, previousLabel: string): string {
  if (previousRate === null || !Number.isFinite(previousRate)) return `${previousLabel}: —`;
  const base = `${previousLabel}: ${percentText(previousRate)}`;
  if (points === null || !Number.isFinite(points)) return base;
  const rounded = Math.round(Math.abs(points));
  if (rounded === 0) return `${base} · igual`;
  const unit = rounded === 1 ? 'punto' : 'puntos';
  return `${base} · ${String(rounded)} ${unit} ${points > 0 ? 'más' : 'menos'}`;
}

/** "3 cuotas y 1 compra". */
function chargesText(month: CommittedMonth): string {
  const parts: string[] = [];
  if (month.installments > 0) parts.push(month.installments === 1 ? '1 cuota' : `${String(month.installments)} cuotas`);
  if (month.singles > 0) parts.push(month.singles === 1 ? '1 compra' : `${String(month.singles)} compras`);
  return parts.join(' y ');
}

/** Barra fina con SVG: el ancho va en un atributo, porque la CSP no permite estilos inline. */
function Bar({ percent }: { readonly percent: number | null }) {
  const width = percent === null || !Number.isFinite(percent) ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <svg className="summary-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <rect className="summary-bar-track" x="0" y="0" width="100" height="4" rx="2" />
      <rect className="summary-bar-fill" x="0" y="0" width={width} height="4" rx="2" />
    </svg>
  );
}

function sourceName(key: SourceKey, lookups: Lookups): string {
  if (key.startsWith('account:')) {
    return lookups.accountById.get(key.slice('account:'.length))?.name ?? 'Cuenta desconocida';
  }
  return lookups.cardById.get(key.slice('card:'.length))?.name ?? 'Tarjeta desconocida';
}

interface CategoryRow {
  readonly categoryId: string;
  readonly amountMinor: number;
  readonly percent: number | null;
  readonly change: Change | null;
}

/** Las filas de categorías: con comparación, también las que bajaron a 0 (al final). */
function categoryRows(data: CurrencySummary, comparison: CurrencyComparison | null): CategoryRow[] {
  if (comparison === null) return data.byCategory.map((item) => ({ ...item, change: null }));
  const percentById = new Map(data.byCategory.map((item) => [item.categoryId, item.percent]));
  return comparison.byCategory.map((item) => ({
    categoryId: item.categoryId,
    amountMinor: item.current,
    percent: percentById.get(item.categoryId) ?? (data.expense === 0 ? null : 0),
    change: item,
  }));
}

interface StatProps {
  readonly label: string;
  readonly value: string;
  readonly negative: boolean;
  readonly change: string | null;
}

function Stat({ label, value, negative, change }: StatProps) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className={negative ? 'stat-value negative' : 'stat-value'}>{value}</span>
      {change !== null && <span className="summary-change">{change}</span>}
    </div>
  );
}

interface CurrencyCardProps {
  readonly currency: Currency;
  readonly data: CurrencySummary;
  /** `null` sin comparación (sin mes anterior, mes anterior vacío o no disponible). */
  readonly comparison: CurrencyComparison | null;
  readonly previous: CurrencySummary | null;
  readonly previousLabel: string;
  readonly lookups: Lookups;
}

function CurrencyCard({ currency, data, comparison, previous, previousLabel, lookups }: CurrencyCardProps) {
  const rows = categoryRows(data, comparison);
  const changeOf = (change: Change): string | null =>
    comparison === null ? null : changeText(change, previousLabel, currency);
  return (
    <section className="summary-card" aria-label={currency === 'ARS' ? 'Pesos' : 'Dólares'}>
      <h2>{currency === 'ARS' ? 'Pesos' : 'Dólares'}</h2>
      <div className="summary-stats">
        <Stat
          label="Ingresos"
          value={money(data.income, currency)}
          negative={false}
          change={comparison === null ? null : changeOf(comparison.income)}
        />
        <Stat
          label="Gastos"
          value={money(data.expense, currency)}
          negative={false}
          change={comparison === null ? null : changeOf(comparison.expense)}
        />
        <Stat
          label="Ahorro"
          value={money(data.savings, currency)}
          negative={data.savings < 0}
          change={comparison === null ? null : changeOf(comparison.savings)}
        />
        <Stat
          label="Tasa de ahorro"
          value={percentText(data.savingsRate)}
          negative={data.savingsRate !== null && data.savingsRate < 0}
          change={
            comparison === null || previous === null
              ? null
              : rateChangeText(previous.savingsRate, comparison.savingsRatePoints, previousLabel)
          }
        />
      </div>

      <h3>Por categoría</h3>
      {rows.length === 0 ? (
        <p className="hint">Sin gastos este mes.</p>
      ) : (
        <ul className="summary-list">
          {rows.map((item) => {
            const category = lookups.categoryById.get(item.categoryId);
            return (
              <li key={item.categoryId}>
                <CategoryIcon icon={category?.icon ?? null} size="sm" />
                <div className="summary-item">
                  <div className="summary-line">
                    <span className="summary-name">{category?.name ?? 'Categoría desconocida'}</span>
                    <span className="summary-figures">
                      <span className="summary-amount">{money(item.amountMinor, currency)}</span>
                      <span className="summary-percent">{percentText(item.percent)}</span>
                    </span>
                  </div>
                  <Bar percent={item.percent} />
                  {item.change !== null && (
                    <span className="summary-change">{changeText(item.change, previousLabel, currency)}</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <h3>Por medio de pago</h3>
      {data.bySource.length === 0 ? (
        <p className="hint">Sin gastos este mes.</p>
      ) : (
        <ul className="summary-list">
          {data.bySource.map((item) => (
            <li key={item.key}>
              <IconBadge name={item.key.startsWith('card:') ? 'credit-card' : 'wallet'} size="sm" />
              <div className="summary-item">
                <div className="summary-line">
                  <span className="summary-name">{sourceName(item.key, lookups)}</span>
                  <span className="summary-figures">
                    <span className="summary-amount">{money(item.amountMinor, currency)}</span>
                    <span className="summary-percent">{percentText(item.percent)}</span>
                  </span>
                </div>
                <Bar percent={item.percent} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface CommittedBlockProps {
  /** `null` si desbordó. */
  readonly committed: Committed | null;
  readonly from: YearMonth | null;
}

function CommittedBlock({ committed, from }: CommittedBlockProps) {
  const [showAll, setShowAll] = useState(false);
  if (from === null) return null;
  const currencies = committed === null ? [] : committedCurrencies(committed);
  const visible =
    committed === null ? [] : showAll ? committed.months : committed.months.slice(0, COMMITTED_VISIBLE);
  return (
    <section className="summary-card committed" aria-labelledby="committed-title">
      <h2 id="committed-title">Ya comprometido en tarjetas</h2>
      <p className="hint">Desde {formatMonthLabel(from)} · cuotas y compras después del cierre</p>
      {committed === null ? (
        <p className="hint">No disponible.</p>
      ) : committed.months.length === 0 ? (
        <p className="hint">No hay cuotas ni compras para los meses que vienen.</p>
      ) : (
        <>
          <ul className="committed-list">
            {visible.map((month) => (
              <li key={month.period}>
                <div className="committed-month">
                  <span className="committed-label">{shortMonthYear(month.period)}</span>
                  <span className="committed-count">{chargesText(month)}</span>
                </div>
                <div className="committed-amounts">
                  {currencies.map((currency) => (
                    <span key={currency} className="summary-amount">
                      {month.byCurrency[currency] === 0 ? '—' : money(month.byCurrency[currency], currency)}
                    </span>
                  ))}
                </div>
              </li>
            ))}
            <li className="committed-total">
              <div className="committed-month">
                <span className="committed-label">Total</span>
              </div>
              <div className="committed-amounts">
                {currencies.map((currency) => (
                  <span key={currency} className="summary-amount">
                    {money(committed.total[currency], currency)}
                  </span>
                ))}
              </div>
            </li>
          </ul>
          {!showAll && committed.months.length > COMMITTED_VISIBLE && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setShowAll(true);
              }}
            >
              Ver los {String(committed.months.length)} meses
            </button>
          )}
        </>
      )}
    </section>
  );
}

interface Comparison {
  readonly previous: MonthSummary;
  readonly result: MonthComparison;
}

export function SummaryScreen({ snapshot, initialMonth }: SummaryScreenProps) {
  const currentMonth = monthOf(todayIn(new Date()));
  const [month, setMonth] = useState<YearMonth>(initialMonth ?? currentMonth);
  const [view, setView] = useState<SummaryView>('flow');
  const lookups = useLookups(snapshot);
  const { transactions, cards, categories } = snapshot;

  const summary = useMemo((): MonthSummary | null => {
    try {
      return monthSummary(month, transactions, cards, categories, view);
    } catch {
      return null; // desborde: "Resumen no disponible"
    }
  }, [month, view, transactions, cards, categories]);

  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);

  const comparison = useMemo((): Comparison | null => {
    if (summary === null || prev === null) return null;
    try {
      const previous = monthSummary(prev, transactions, cards, categories, view);
      const result = compareMonths(summary, previous, prev);
      return result === null ? null : { previous, result };
    } catch {
      return null; // desborde: el resumen se ve igual, sin comparación
    }
  }, [summary, prev, view, transactions, cards, categories]);

  const committedFrom = shiftMonth(currentMonth, 1);
  const committed = useMemo((): Committed | null => {
    try {
      return committedAfter(cards, transactions, currentMonth);
    } catch {
      return null; // desborde: "No disponible"
    }
  }, [cards, transactions, currentMonth]);

  const label = formatMonthLabel(month);
  const previousLabel = prev === null ? '' : shortMonth(prev);
  const showComparison = comparison !== null && !comparison.result.previousEmpty;

  return (
    <main className="summary-screen">
      <h1 className="visually-hidden">Resumen</h1>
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
        <h2>{label}</h2>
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

      <div className="kind-toggle summary-view" role="group" aria-label="Vista">
        <button
          type="button"
          aria-pressed={view === 'flow'}
          onClick={() => {
            setView('flow');
          }}
        >
          Flujo
        </button>
        <button
          type="button"
          aria-pressed={view === 'consumption'}
          onClick={() => {
            setView('consumption');
          }}
        >
          Consumo
        </button>
      </div>

      {summary === null ? (
        <p className="hint">Resumen no disponible para {label}.</p>
      ) : summary.isEmpty ? (
        <p className="hint">
          {view === 'flow' ? `No hay movimientos en ${label}.` : `No hay compras con fecha en ${label}.`}
        </p>
      ) : (
        <>
          {month === currentMonth && <p className="hint summary-note">{capitalized(label.split(' ')[0] ?? label)} va hasta hoy.</p>}
          {comparison !== null && comparison.result.previousEmpty && prev !== null && (
            <p className="hint summary-note">Sin movimientos en {formatMonthLabel(prev)} para comparar.</p>
          )}
          {summaryCurrencies(summary).map((currency) => (
            <CurrencyCard
              key={currency}
              currency={currency}
              data={summary.byCurrency[currency]}
              comparison={showComparison ? comparison.result.byCurrency[currency] : null}
              previous={showComparison ? comparison.previous.byCurrency[currency] : null}
              previousLabel={previousLabel}
              lookups={lookups}
            />
          ))}
          {summary.unclassified > 0 && (
            <p className="hint">
              {summary.unclassified === 1
                ? '1 movimiento sin categoría válida (no sumado).'
                : `${String(summary.unclassified)} movimientos sin categoría válida (no sumados).`}
            </p>
          )}
        </>
      )}

      <CommittedBlock committed={committed} from={committedFrom} />

      <p className="hint">
        {view === 'flow'
          ? 'Los gastos con tarjeta suman en el mes de su resumen.'
          : 'Las compras con tarjeta suman completas en el mes de la compra, aunque sean en cuotas.'}
      </p>
    </main>
  );
}
