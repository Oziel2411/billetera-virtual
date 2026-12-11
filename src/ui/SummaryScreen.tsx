import { useMemo, useState } from 'react';
import type { VaultSnapshot } from '../app';
import { formatMonthLabel, formatMoney, monthOf, monthSummary, shiftMonth, summaryCurrencies, todayIn } from '../domain';
import type { Currency, CurrencySummary, MonthSummary, SourceKey, YearMonth } from '../domain';
import { CategoryIcon, Icon, IconBadge } from './icons';
import { useLookups } from './MonthList';
import type { Lookups } from './MonthList';

interface SummaryScreenProps {
  readonly snapshot: VaultSnapshot;
}

function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** "34 %", "<1 %" o "—". Solo para mostrar. */
function percentText(percent: number | null): string {
  if (percent === null || !Number.isFinite(percent)) return '—';
  if (percent > 0 && percent < 0.5) return '<1 %';
  return `${String(Math.round(percent))} %`;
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

interface CurrencyCardProps {
  readonly currency: Currency;
  readonly data: CurrencySummary;
  readonly lookups: Lookups;
}

function CurrencyCard({ currency, data, lookups }: CurrencyCardProps) {
  return (
    <section className="summary-card" aria-label={currency === 'ARS' ? 'Pesos' : 'Dólares'}>
      <h2>{currency === 'ARS' ? 'Pesos' : 'Dólares'}</h2>
      <div className="summary-stats">
        <div className="stat">
          <span className="stat-label">Ingresos</span>
          <span className="stat-value">{money(data.income, currency)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">Gastos</span>
          <span className="stat-value">{money(data.expense, currency)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">Ahorro</span>
          <span className={data.savings < 0 ? 'stat-value negative' : 'stat-value'}>
            {money(data.savings, currency)}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">Tasa de ahorro</span>
          <span className={data.savingsRate !== null && data.savingsRate < 0 ? 'stat-value negative' : 'stat-value'}>
            {percentText(data.savingsRate)}
          </span>
        </div>
      </div>

      <h3>Por categoría</h3>
      {data.byCategory.length === 0 ? (
        <p className="hint">Sin gastos este mes.</p>
      ) : (
        <ul className="summary-list">
          {data.byCategory.map((item) => {
            const category = lookups.categoryById.get(item.categoryId);
            return (
              <li key={item.categoryId}>
                <CategoryIcon icon={category?.icon ?? null} size="sm" />
                <div className="summary-item">
                  <div className="summary-line">
                    <span className="summary-name">{category?.name ?? 'Categoría desconocida'}</span>
                    <span className="summary-amount">{money(item.amountMinor, currency)}</span>
                    <span className="summary-percent">{percentText(item.percent)}</span>
                  </div>
                  <Bar percent={item.percent} />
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
                  <span className="summary-amount">{money(item.amountMinor, currency)}</span>
                  <span className="summary-percent">{percentText(item.percent)}</span>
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

export function SummaryScreen({ snapshot }: SummaryScreenProps) {
  const [month, setMonth] = useState<YearMonth>(() => monthOf(todayIn(new Date())));
  const lookups = useLookups(snapshot);

  const summary = useMemo((): MonthSummary | null => {
    try {
      return monthSummary(month, snapshot.transactions, snapshot.cards, snapshot.categories);
    } catch {
      return null; // desborde: "Resumen no disponible"
    }
  }, [month, snapshot.transactions, snapshot.cards, snapshot.categories]);

  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const label = formatMonthLabel(month);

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

      {summary === null ? (
        <p className="hint">Resumen no disponible para {label}.</p>
      ) : summary.isEmpty ? (
        <p className="hint">No hay movimientos en {label}.</p>
      ) : (
        <>
          {summaryCurrencies(summary).map((currency) => (
            <CurrencyCard key={currency} currency={currency} data={summary.byCurrency[currency]} lookups={lookups} />
          ))}
          {summary.unclassified > 0 && (
            <p className="hint">
              {summary.unclassified === 1
                ? '1 movimiento sin categoría válida (no sumado).'
                : `${String(summary.unclassified)} movimientos sin categoría válida (no sumados).`}
            </p>
          )}
          <p className="hint">Los gastos con tarjeta suman en el mes de su resumen.</p>
        </>
      )}
    </main>
  );
}
