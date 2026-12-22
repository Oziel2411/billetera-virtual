// Vencimientos (docs/PLAN-F11.md, D11 a D13): qué vence, cuándo y en qué estado. Puro: "hoy" viene de afuera.
import type { Card } from './card';
import type { Category } from './category';
import { creditLabel } from './credit';
import type { Credit } from './credit';
import { compareDates, daysBetween, formatMonthLabel, shiftMonth } from './dates';
import type { LocalDate, YearMonth } from './dates';
import type { Currency } from './money';
import type { CardPayment } from './payment';
import { nextOccurrenceDate, ruleLabel } from './recurring';
import type { RecurringRule } from './recurring';
import { dueOf, pendingMinimum, statementBalance, statementFor } from './statement';
import type { PendingMinimum } from './statement';
import type { Transaction } from './transaction';

/** El estado de un resumen en la lista. */
export type StatementStatus = 'next' | 'open' | 'overdue' | 'unpaid' | 'paid' | 'empty';

export interface StatementSummary {
  readonly period: YearMonth;
  /** Vencimiento del resumen (null si no se puede calcular). */
  readonly due: LocalDate | null;
  /** Cargos del resumen, por moneda. null si el total desborda. */
  readonly debt: Record<Currency, number> | null;
  /** Lo que falta pagar (cargos − pagos). null si el total desborda. */
  readonly balance: Record<Currency, number> | null;
}

/** Algo para pagar: un saldo positivo en alguna moneda. */
export function owes(balance: Record<Currency, number> | null): boolean {
  return balance !== null && (balance.ARS > 0 || balance.USD > 0);
}

/**
 * El estado de un resumen. `open` es el que está en curso (todavía no cerró) y `next` el que viene.
 * Un resumen cerrado está pagado si no queda saldo; vencido si queda saldo y ya pasó el vencimiento.
 */
export function statementStatus(summary: StatementSummary, open: YearMonth, today: LocalDate): StatementStatus {
  if (summary.period > open) return 'next';
  if (summary.period === open) return 'open';
  if (owes(summary.balance)) return summary.due !== null && summary.due < today ? 'overdue' : 'unpaid';
  const hadDebt = summary.debt !== null && (summary.debt.ARS !== 0 || summary.debt.USD !== 0);
  return hadDebt ? 'paid' : 'empty';
}

/** Con cuántos días de anticipación se avisa: lo que se puede elegir en Ajustes (D11). */
export const DUE_NOTICE_OPTIONS = [3, 5, 7, 10] as const;
export const DEFAULT_DUE_NOTICE_DAYS = 5;
/** La lista muestra lo que vence de hoy a 30 días (D13). */
export const DUES_HORIZON_DAYS = 30;
/**
 * Cuántos resúmenes cerrados se miran por tarjeta. Son los mismos que muestra Tarjetas: uno más viejo
 * daría un aviso que no se puede resolver, porque ahí no hay dónde registrar su pago.
 */
const CLOSED_STATEMENTS = 2;

/** `credit` queda para las cuotas de créditos (F11b). */
export type DueKind = 'card' | 'credit' | 'recurring';
/** `confirm` ("¿Se debitó?") es solo para cuotas de créditos (D12, F11b). */
export type DueState = 'overdue' | 'confirm' | 'today' | 'soon' | 'later';

export interface DueItem {
  readonly kind: DueKind;
  /** Id de la tarjeta, del crédito o de la regla. */
  readonly id: string;
  /** Período del resumen, número de cuota o período de la regla. */
  readonly ref: string;
  readonly date: LocalDate;
  /** Lo que hay que pagar, por moneda. Nunca negativo. */
  readonly amounts: Record<Currency, number>;
  /** Solo mientras lo pagado no cubra el mínimo. */
  readonly minimum?: PendingMinimum;
  /** "Visa Ejemplo · resumen de diciembre", "Alquiler". */
  readonly label: string;
  readonly state: DueState;
  /** Días que faltan: negativo si ya venció. */
  readonly days: number;
}

export interface DuesInput {
  readonly cards: readonly Card[];
  readonly transactions: readonly Transaction[];
  readonly cardPayments: readonly CardPayment[];
  readonly recurringRules: readonly RecurringRule[];
  readonly categories: readonly Category[];
  /** Los créditos (F11b). Sin ellos, no hay cuotas en la lista. */
  readonly credits?: readonly Credit[];
}

/** Un vencimiento sin su estado, que depende de hoy y de la ventana. */
type RawDue = Omit<DueItem, 'state' | 'days'>;

/** Los resúmenes cerrados con saldo de las tarjetas activas. Puede lanzar RangeError si un total desborda. */
function cardDues(input: DuesInput, today: LocalDate): RawDue[] {
  const dues: RawDue[] = [];
  for (const card of input.cards) {
    if (card.archived) continue;
    const open = statementFor(card, today);
    if (open === null) continue;
    for (let back = 1; back <= CLOSED_STATEMENTS; back++) {
      const period = shiftMonth(open, -back);
      const date = period === null ? null : dueOf(card, period);
      if (period === null || date === null) continue;
      const { debt, balance } = statementBalance(card, input.transactions, input.cardPayments, period);
      if (!owes(balance)) continue;
      const override = card.overrides.find((item) => item.period === period);
      const minimum = pendingMinimum(override, debt, balance);
      dues.push({
        kind: 'card',
        id: card.id,
        ref: period,
        date,
        amounts: { ARS: Math.max(balance.ARS, 0), USD: Math.max(balance.USD, 0) },
        ...(minimum !== null && { minimum }),
        // Solo el nombre del mes: son los dos últimos resúmenes, el año no agrega nada.
        label: `${card.name} · resumen de ${formatMonthLabel(period).split(' ')[0] ?? ''}`,
      });
    }
  }
  return dues;
}

/**
 * La próxima fecha de cada regla activa, solo si es posterior a hoy: lo de hoy y lo atrasado están en
 * "Para confirmar" (D12). Un ingreso (el sueldo) no es algo que vence: no aparece.
 */
function recurringDues(input: DuesInput, today: LocalDate): RawDue[] {
  const incomes = new Set(input.categories.filter((item) => item.kind === 'income').map((item) => item.id));
  const dues: RawDue[] = [];
  for (const rule of input.recurringRules) {
    const { amountMinor, currency, categoryId } = rule.template;
    const date = nextOccurrenceDate(rule);
    if (date === null || compareDates(date, today) <= 0 || incomes.has(categoryId)) continue;
    dues.push({
      kind: 'recurring',
      id: rule.id,
      ref: rule.nextPeriod,
      date,
      amounts: { ARS: currency === 'ARS' ? amountMinor : 0, USD: currency === 'USD' ? amountMinor : 0 },
      label: ruleLabel(rule, input.categories),
    });
  }
  return dues;
}

/**
 * Las cuotas sin pagar de los créditos (D11). Una cuota que ya venció (o vence hoy) no está "vencida": el proveedor
 * la debita solo, y queda para confirmar (D12).
 */
function creditDues(input: DuesInput): RawDue[] {
  const dues: RawDue[] = [];
  for (const credit of input.credits ?? []) {
    const total = credit.installments.length;
    for (const item of credit.installments) {
      if (item.payment !== undefined) continue;
      dues.push({
        kind: 'credit',
        id: credit.id,
        ref: String(item.number),
        date: item.due,
        amounts: { ARS: credit.currency === 'ARS' ? item.amountMinor : 0, USD: credit.currency === 'USD' ? item.amountMinor : 0 },
        label: `${creditLabel(credit, input.categories)} · cuota ${String(item.number)} de ${String(total)}`,
      });
    }
  }
  return dues;
}

function stateFor(kind: DueKind, days: number, windowDays: number): DueState {
  if (kind === 'credit' && days <= 0) return 'confirm';
  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  return days <= windowDays ? 'soon' : 'later';
}

const KIND_ORDER: Record<DueKind, number> = { card: 0, credit: 1, recurring: 2 };

/**
 * Lo vencido y lo que vence de hoy a `horizonDays` días, por fecha (lo vencido más viejo, primero) y, a
 * igual fecha, tarjetas, créditos y recurrentes. Puede lanzar RangeError si un total desborda.
 * Una cuota que ya venció (para confirmar) queda arriba, con lo vencido.
 */
export function upcomingDues(
  input: DuesInput,
  today: LocalDate,
  windowDays: number,
  horizonDays: number = DUES_HORIZON_DAYS,
): DueItem[] {
  return [...cardDues(input, today), ...creditDues(input), ...recurringDues(input, today)]
    .map((due): DueItem => {
      const days = daysBetween(today, due.date);
      return { ...due, days, state: stateFor(due.kind, days, windowDays) };
    })
    .filter((item) => item.days <= horizonDays)
    .sort(
      (a, b) =>
        compareDates(a.date, b.date) ||
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        a.label.localeCompare(b.label, 'es') ||
        a.id.localeCompare(b.id),
    );
}

export interface DuesCount {
  readonly overdue: number;
  /** Cuotas de créditos que ya vencieron y hay que confirmar ("¿Se debitó?", D12). */
  readonly confirm: number;
  /** Lo que vence hoy o dentro de la ventana. */
  readonly soon: number;
}

/** Lo que cuenta el aviso de Cargar (D13). `null` si no hay nada vencido, para confirmar ni dentro de la ventana. */
export function duesBanner(items: readonly DueItem[]): DuesCount | null {
  const overdue = items.filter((item) => item.state === 'overdue').length;
  const confirm = items.filter((item) => item.state === 'confirm').length;
  const soon = items.filter((item) => item.state === 'today' || item.state === 'soon').length;
  return overdue === 0 && confirm === 0 && soon === 0 ? null : { overdue, confirm, soon };
}
