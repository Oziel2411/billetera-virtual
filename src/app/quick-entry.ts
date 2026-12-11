import {
  AmountParseError,
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  MAX_INSTALLMENTS,
  formatAmountInput,
  installmentAmounts,
  parseAmountInput,
  todayIn,
} from '../domain';
import type {
  Account,
  AmountParseReason,
  Card,
  Category,
  CategoryKind,
  Currency,
  LocalDate,
  Transaction,
  TransactionInput,
  TransactionSource,
} from '../domain';

export interface Draft {
  readonly kind: CategoryKind;
  /** Tal cual se tipeó. */
  readonly amountText: string;
  readonly categoryId: string | null;
  /** Medio de pago: cuenta o tarjeta. */
  readonly source: TransactionSource | null;
  /** Solo se usa con tarjeta (ARS por defecto); con cuenta manda la moneda de la cuenta. */
  readonly currency: Currency;
  /** Solo se usa con tarjeta; con cuenta se ignora. Tal cual se tipeó; `'1'` = un pago. */
  readonly installmentsText: string;
  /** `null` = hoy: se resuelve al guardar. */
  readonly date: LocalDate | null;
  /** Sin trim: lo hace el dominio. */
  readonly note: string;
}

export type DraftError =
  | { readonly field: 'amount'; readonly reason: AmountParseReason | 'zero' }
  | { readonly field: 'installments' }
  | { readonly field: 'category' }
  | { readonly field: 'source' };

export type DraftResult =
  | { readonly ok: true; readonly input: TransactionInput }
  | { readonly ok: false; readonly error: DraftError };

const RECENT_WINDOW = 20;

/** Centavos si el texto es un monto válido mayor a 0; `null` en cualquier otro caso. Nunca lanza: se usa en el render. */
export function previewAmount(amountText: string): number | null {
  try {
    const minor = parseAmountInput(amountText);
    return minor > 0 ? minor : null;
  } catch {
    return null;
  }
}

/** Entero de 1 a 72, solo dígitos; `null` en cualquier otro caso. Nunca lanza. */
export function parseInstallments(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[0-9]{1,3}$/.test(trimmed)) return null;
  const value = parseInt(trimmed, 10);
  return value >= 1 && value <= MAX_INSTALLMENTS ? value : null;
}

/**
 * Montos de cada cuota (la primera se lleva el resto), o `null` si el monto o las cuotas son inválidos
 * (o el monto no alcanza para 1 centavo por cuota). Nunca lanza: se usa en el render.
 */
export function previewInstallments(amountText: string, installmentsText: string): number[] | null {
  const total = previewAmount(amountText);
  const count = parseInstallments(installmentsText);
  if (total === null || count === null || total < count) return null;
  try {
    return installmentAmounts(total, count);
  } catch {
    return null;
  }
}

function orderByDefaults<T extends { readonly id: string; readonly name: string }>(
  items: readonly T[],
  defaults: readonly { readonly id: string }[],
): T[] {
  const rank = new Map<string, number>(defaults.map((item, index) => [item.id, index]));
  return [...items].sort((a, b) => {
    const rankA = rank.get(a.id);
    const rankB = rank.get(b.id);
    if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
    if (rankA !== undefined) return -1;
    if (rankB !== undefined) return 1;
    return a.name.localeCompare(b.name, 'es');
  });
}

/**
 * Sin archivadas (salvo `keepId`, la que ya usa un movimiento que se edita): primero las por defecto,
 * en su orden; después las demás por nombre.
 */
export function orderAccounts(accounts: readonly Account[], keepId: string | null = null): Account[] {
  return orderByDefaults(
    accounts.filter((account) => !account.archived || account.id === keepId),
    DEFAULT_ACCOUNTS,
  );
}

/** Sin archivadas (salvo `keepId`) y solo del `kind` pedido: primero las por defecto, en su orden; después las demás por nombre. */
export function orderCategories(
  categories: readonly Category[],
  kind: CategoryKind,
  keepId: string | null = null,
): Category[] {
  return orderByDefaults(
    categories.filter((category) => (!category.archived || category.id === keepId) && category.kind === kind),
    DEFAULT_CATEGORIES,
  );
}

/** Sin archivadas (salvo `keepId`), por nombre. */
export function orderCards(cards: readonly Card[], keepId: string | null = null): Card[] {
  return cards.filter((card) => !card.archived || card.id === keepId).sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

function sourceKey(source: TransactionSource): string {
  return source.kind === 'account' ? `account:${source.accountId}` : `card:${source.cardId}`;
}

/**
 * El medio de pago más usado entre los últimos 20 movimientos (por fecha), sin archivados.
 * Empata el orden de las cuentas y después el de las tarjetas. Sin candidato, la primera cuenta.
 */
export function suggestSource(
  transactions: readonly Transaction[],
  accounts: readonly Account[],
  cards: readonly Card[],
): TransactionSource | null {
  const candidates: TransactionSource[] = [
    ...orderAccounts(accounts).map((account): TransactionSource => ({ kind: 'account', accountId: account.id })),
    ...orderCards(cards).map((card): TransactionSource => ({ kind: 'card', cardId: card.id, installments: 1 })),
  ];
  const first = orderAccounts(accounts)[0];
  const fallback: TransactionSource | null =
    first === undefined ? null : { kind: 'account', accountId: first.id };
  const recent = [...transactions]
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1))
    .slice(0, RECENT_WINDOW);
  const counts = new Map<string, number>();
  for (const tx of recent) {
    const key = sourceKey(tx.source);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best: TransactionSource | null = null;
  let bestCount = 0;
  for (const candidate of candidates) {
    const count = counts.get(sourceKey(candidate)) ?? 0;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best ?? fallback;
}

/**
 * Las tarjetas son solo para gastos en F4a (un ingreso con tarjeta sería un reintegro: F4b).
 * Al pasar a Ingreso, una tarjeta (o nada) se reemplaza por el medio sugerido entre las cuentas.
 */
export function sourceForKind(
  kind: CategoryKind,
  current: TransactionSource | null,
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): TransactionSource | null {
  if (kind === 'income' && (current === null || current.kind === 'card')) {
    return suggestSource(transactions, accounts, []);
  }
  return current;
}

/** Valida en el orden visual: monto, cuotas (solo con tarjeta), categoría, medio de pago. Con cuenta la moneda es la de la cuenta; con tarjeta, la del borrador. `now` resuelve la fecha `null` (hoy en Buenos Aires). */
export function buildTransactionInput(
  draft: Draft,
  accounts: readonly Account[],
  cards: readonly Card[],
  now: Date,
): DraftResult {
  let amountMinor: number;
  try {
    amountMinor = parseAmountInput(draft.amountText);
  } catch (error) {
    if (error instanceof AmountParseError) {
      return { ok: false, error: { field: 'amount', reason: error.reason } };
    }
    throw error;
  }
  if (amountMinor === 0) return { ok: false, error: { field: 'amount', reason: 'zero' } };
  const installments = draft.source?.kind === 'card' ? parseInstallments(draft.installmentsText) : 1;
  if (installments === null) return { ok: false, error: { field: 'installments' } };
  if (draft.categoryId === null) return { ok: false, error: { field: 'category' } };
  const resolved = resolveSource(draft, accounts, cards, installments);
  if (resolved === null) return { ok: false, error: { field: 'source' } };
  return {
    ok: true,
    input: {
      date: draft.date ?? todayIn(now),
      amountMinor,
      currency: resolved.currency,
      categoryId: draft.categoryId,
      source: resolved.source,
      note: draft.note,
    },
  };
}

function resolveSource(
  draft: Draft,
  accounts: readonly Account[],
  cards: readonly Card[],
  installments: number,
): { readonly source: TransactionSource; readonly currency: Currency } | null {
  const source = draft.source;
  if (source === null) return null;
  if (source.kind === 'account') {
    const account = accounts.find((candidate) => candidate.id === source.accountId);
    if (account === undefined) return null;
    return { source: { kind: 'account', accountId: account.id }, currency: account.currency };
  }
  const card = cards.find((candidate) => candidate.id === source.cardId);
  if (card === undefined) return null;
  return { source: { kind: 'card', cardId: card.id, installments }, currency: draft.currency };
}

/**
 * El borrador para editar un movimiento: el mismo formulario de la carga, con sus datos.
 * Una categoría inexistente arranca sin categoría (como gasto); un medio inexistente, sin medio. Nunca lanza.
 */
export function draftFromTransaction(
  tx: Transaction,
  accounts: readonly Account[],
  cards: readonly Card[],
  categories: readonly Category[],
): Draft {
  const category = categories.find((candidate) => candidate.id === tx.categoryId);
  const source = tx.source;
  let draftSource: TransactionSource | null = null;
  if (source.kind === 'account') {
    if (accounts.some((account) => account.id === source.accountId)) {
      draftSource = { kind: 'account', accountId: source.accountId };
    }
  } else if (cards.some((card) => card.id === source.cardId)) {
    draftSource = { kind: 'card', cardId: source.cardId, installments: source.installments };
  }
  return {
    kind: category?.kind ?? 'expense',
    amountText: formatAmountInput(tx.amountMinor),
    categoryId: category === undefined ? null : category.id,
    source: draftSource,
    currency: tx.currency,
    installmentsText: source.kind === 'card' ? String(source.installments) : '1',
    date: tx.date,
    note: tx.note,
  };
}

/** Los ids a conservar en las listas al editar: lo que ya usa el movimiento, aunque esté archivado. */
export function keepIdsOf(tx: Transaction | null): {
  readonly categoryId: string | null;
  readonly accountId: string | null;
  readonly cardId: string | null;
} {
  if (tx === null) return { categoryId: null, accountId: null, cardId: null };
  return {
    categoryId: tx.categoryId,
    accountId: tx.source.kind === 'account' ? tx.source.accountId : null,
    cardId: tx.source.kind === 'card' ? tx.source.cardId : null,
  };
}
