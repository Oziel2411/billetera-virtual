// Lo que muestra Inicio (docs/PLAN-R6.md, R6b). Puro: se testea sin componentes.
import { formatMoney, percentOf } from '../domain';
import type { Committed, Currency, DueItem, LocalDate, MonthSummary, Transaction, YearMonth } from '../domain';
import { monthName } from './budget-text';
import { dueAmountText } from './dues-text';

export interface StartBalance {
  readonly currency: Currency;
  /** left: queda algo (o cero justo). over: gastó más de lo que entró. spent: no hubo ingresos. */
  readonly state: 'left' | 'over' | 'spent';
  /** Lo que va en grande, siempre positivo o cero. */
  readonly amountMinor: number;
  readonly income: number;
  readonly expense: number;
  /** Para la barra; `null` = sin barra (sin ingresos). */
  readonly percent: number | null;
}

export interface StartSummary {
  readonly main: StartBalance | null;
  readonly other: StartBalance | null;
}

function balanceOf(summary: MonthSummary, currency: Currency): StartBalance | null {
  const { income, expense, savings } = summary.byCurrency[currency];
  if (income <= 0 && expense <= 0) return null;
  const base = { currency, income, expense };
  if (income === 0) return { ...base, state: 'spent', amountMinor: expense, percent: null };
  if (savings < 0) return { ...base, state: 'over', amountMinor: -savings, percent: 100 };
  return { ...base, state: 'left', amountMinor: savings, percent: percentOf(expense, income) };
}

/** Los pesos van en grande; los dólares, solos o en una línea aparte. Nunca se suman. */
export function startSummary(summary: MonthSummary): StartSummary {
  const ars = balanceOf(summary, 'ARS');
  const usd = balanceOf(summary, 'USD');
  return ars === null ? { main: usd, other: null } : { main: ars, other: usd };
}

/** "Te queda este mes", "Te pasaste por" o "Gastaste este mes". */
export function balanceLabel(balance: StartBalance): string {
  switch (balance.state) {
    case 'left':
      return 'Te queda este mes';
    case 'over':
      return 'Te pasaste por';
    case 'spent':
      return 'Gastaste este mes';
    default: {
      const _exhaustive: never = balance.state;
      return _exhaustive;
    }
  }
}

/** La segunda línea: `other` es siempre la de dólares. */
export function otherBalanceText(balance: StartBalance): string {
  const amount = formatMoney({ amountMinor: balance.amountMinor, currency: balance.currency });
  switch (balance.state) {
    case 'left':
      return `En dólares: te queda ${amount}`;
    case 'over':
      return `En dólares: te pasaste por ${amount}`;
    case 'spent':
      return `En dólares: gastaste ${amount}`;
    default: {
      const _exhaustive: never = balance.state;
      return _exhaustive;
    }
  }
}

/** Los centavos aparte, para dibujarlos más chicos: { whole: '$ 605.650', cents: ',00' }. */
export function splitMoney(amountMinor: number, currency: Currency): { readonly whole: string; readonly cents: string } {
  const text = formatMoney({ amountMinor, currency });
  const comma = text.lastIndexOf(',');
  return { whole: text.slice(0, comma), cents: text.slice(comma) };
}

/** "En enero ya tenés $ 49.800,00 comprometidos", solo del mes que viene; null si no hay nada. */
export function committedText(committed: Committed, next: YearMonth | null): string | null {
  if (next === null) return null;
  const month = committed.months.find((candidate) => candidate.period === next);
  if (month === undefined) return null;
  const amounts = dueAmountText(month.byCurrency);
  return amounts === '' ? null : `En ${monthName(next)} ya tenés ${amounts} comprometidos`;
}

/** Lo que se avisa arriba: lo vencido y las cuotas por confirmar. */
export function urgentDues(items: readonly DueItem[]): DueItem[] {
  return items.filter((item) => item.state === 'overdue' || item.state === 'confirm');
}

/**
 * Los próximos: sin lo vencido ni lo que falta confirmar (ya está en el aviso). Todo lo que vence dentro del
 * aviso, y hasta completar `min` con lo que sigue. La entrada viene ordenada por fecha.
 */
export function nextPayments(items: readonly DueItem[], min = 3): DueItem[] {
  const near = items.filter((item) => item.state === 'today' || item.state === 'soon');
  const later = items.filter((item) => item.state === 'later');
  return [...near, ...later.slice(0, Math.max(0, min - near.length))];
}

/** Los últimos movimientos hasta hoy, en el mismo orden que Movimientos (fecha descendente, desempate por id). */
export function recentTransactions(transactions: readonly Transaction[], today: LocalDate, limit = 3): Transaction[] {
  return transactions
    .filter((tx) => tx.date <= today)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      if (a.id === b.id) return 0;
      return a.id < b.id ? -1 : 1;
    })
    .slice(0, limit);
}
