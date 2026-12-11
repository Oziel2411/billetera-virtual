import type { Card } from './card';
import { chargesOf, installmentAmounts } from './charges';
import { monthOf } from './dates';
import type { LocalDate, YearMonth } from './dates';
import type { CardPayment } from './payment';
import type { DayRows, MonthRow } from './queries';
import { isStatementLocked } from './statement';
import type { Transaction, TransactionSource } from './transaction';

/** Clave de un medio de pago: una cuenta o una tarjeta. */
export type SourceKey = `account:${string}` | `card:${string}`;

export function sourceKeyOf(source: TransactionSource): SourceKey {
  return source.kind === 'account' ? `account:${source.accountId}` : `card:${source.cardId}`;
}

export interface HistoryFilter {
  readonly categoryId: string | null;
  readonly source: SourceKey | null;
}

export function isFilterActive(filter: HistoryFilter): boolean {
  return filter.categoryId !== null || filter.source !== null;
}

/** Los movimientos que pasan el filtro, en el mismo orden. Sin filtro, una copia. */
export function filterTransactions(
  transactions: readonly Transaction[],
  filter: HistoryFilter,
): Transaction[] {
  return transactions.filter(
    (tx) =>
      (filter.categoryId === null || tx.categoryId === filter.categoryId) &&
      (filter.source === null || sourceKeyOf(tx.source) === filter.source),
  );
}

/** Para comparar: sin tildes, en minúsculas y sin espacios en los bordes. */
export function normalizeSearch(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es-AR').trim();
}

const AMOUNT_PREFIX = /^[0-9]+(,[0-9]{0,2})?$/;

/**
 * El comienzo de un monto que se busca, como texto comparable con `amountSearchText`:
 * sin `$`, `US$`, espacios ni puntos de miles. `null` si la búsqueda no es un número. Nunca lanza.
 */
export function searchAmountPrefix(query: string): string | null {
  const text = query
    .trim()
    .replace(/^(us\$|u\$s|\$)/i, '')
    .replace(/\s+/g, '')
    .replaceAll('.', '');
  return AMOUNT_PREFIX.test(text) ? text : null;
}

/** Dígitos sin separador de miles, coma y siempre 2 decimales: `150050` da `"1500,50"`. */
export function amountSearchText(amountMinor: number): string {
  const abs = Math.abs(amountMinor);
  const cents = abs % 100;
  const whole = (abs - cents) / 100;
  return `${String(whole)},${cents < 10 ? '0' : ''}${String(cents)}`;
}

export interface HistorySearch {
  /** La búsqueda normalizada, para la nota. */
  readonly text: string;
  /** El comienzo de un monto, o `null` si la búsqueda no es un número. */
  readonly amountPrefix: string | null;
}

/** `null` si la búsqueda está vacía o es solo de espacios. */
export function createSearch(query: string): HistorySearch | null {
  const text = normalizeSearch(query);
  if (text === '') return null;
  return { text, amountPrefix: searchAmountPrefix(query) };
}

/** Los montos con los que se compara: el total y, en cuotas, el valor de cada cuota. Nunca lanza. */
function searchableAmounts(tx: Transaction): number[] {
  const amounts = [tx.amountMinor];
  if (tx.source.kind === 'card' && tx.source.installments > 1) {
    try {
      for (const amount of installmentAmounts(tx.amountMinor, tx.source.installments)) {
        if (!amounts.includes(amount)) amounts.push(amount);
      }
    } catch {
      // Cuotas inválidas: solo el total.
    }
  }
  return amounts;
}

/** La nota contiene la búsqueda, o el total o una cuota empiezan con el número buscado. */
export function matchesSearch(tx: Transaction, search: HistorySearch): boolean {
  if (normalizeSearch(tx.note).includes(search.text)) return true;
  const prefix = search.amountPrefix;
  if (prefix === null) return false;
  return searchableAmounts(tx).some((amount) => amountSearchText(amount).startsWith(prefix));
}

export interface SearchMonth {
  readonly month: YearMonth;
  readonly days: readonly DayRows[];
}

export interface SearchResult {
  /** Los primeros `limit` resultados, por mes y por día. */
  readonly months: readonly SearchMonth[];
  /** Cuántos coinciden en total, aunque no se muestren. */
  readonly total: number;
  readonly shown: number;
}

function compareByDate(a: Transaction, b: Transaction): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1; // fecha descendente
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1; // desempate estable por id, como monthView
}

/**
 * Busca en todos los meses: por fecha descendente, corta en `limit` y agrupa por mes y por día.
 * Las filas traen todos los cargos de la compra y `thisMonth` vacío. Nunca lanza.
 */
export function searchHistory(
  transactions: readonly Transaction[],
  cards: readonly Card[],
  search: HistorySearch,
  limit: number,
): SearchResult {
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const matches = transactions.filter((tx) => matchesSearch(tx, search)).sort(compareByDate);
  const shown = matches.slice(0, Math.max(0, limit));
  const months: { month: YearMonth; days: { date: LocalDate; rows: MonthRow[] }[] }[] = [];
  for (const tx of shown) {
    const month = monthOf(tx.date);
    let group = months[months.length - 1];
    if (group?.month !== month) {
      group = { month, days: [] };
      months.push(group);
    }
    let day = group.days[group.days.length - 1];
    if (day?.date !== tx.date) {
      day = { date: tx.date, rows: [] };
      group.days.push(day);
    }
    const card = tx.source.kind === 'card' ? cardById.get(tx.source.cardId) : undefined;
    day.rows.push({ transaction: tx, charges: card === undefined ? [] : chargesOf(card, tx), thisMonth: [] });
  }
  return { months, total: matches.length, shown: shown.length };
}

/** Los resúmenes con pagos donde suma algún cargo de la compra, sin repetir y ordenados. Nunca lanza. */
export function paidPeriodsOf(
  tx: Transaction,
  cards: readonly Card[],
  payments: readonly CardPayment[],
): YearMonth[] {
  if (tx.source.kind !== 'card') return [];
  const cardId = tx.source.cardId;
  const card = cards.find((candidate) => candidate.id === cardId);
  if (card === undefined) return [];
  const periods = new Set<YearMonth>();
  for (const charge of chargesOf(card, tx)) {
    if (charge.period !== null && isStatementLocked(payments, cardId, charge.period)) periods.add(charge.period);
  }
  return [...periods].sort();
}
