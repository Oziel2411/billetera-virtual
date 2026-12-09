import {
  AmountParseError,
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  parseAmountInput,
  todayIn,
} from '../domain';
import type {
  Account,
  AmountParseReason,
  Category,
  CategoryKind,
  LocalDate,
  Transaction,
  TransactionInput,
} from '../domain';

export interface Draft {
  readonly kind: CategoryKind;
  /** Tal cual se tipeó. */
  readonly amountText: string;
  readonly categoryId: string | null;
  readonly accountId: string | null;
  /** `null` = hoy: se resuelve al guardar. */
  readonly date: LocalDate | null;
  /** Sin trim: lo hace el dominio. */
  readonly note: string;
}

export type DraftError =
  | { readonly field: 'amount'; readonly reason: AmountParseReason | 'zero' }
  | { readonly field: 'category' }
  | { readonly field: 'account' };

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

/** Sin archivadas: primero las por defecto, en su orden; después las demás por nombre. */
export function orderAccounts(accounts: readonly Account[]): Account[] {
  return orderByDefaults(
    accounts.filter((account) => !account.archived),
    DEFAULT_ACCOUNTS,
  );
}

/** Sin archivadas y solo del `kind` pedido: primero las por defecto, en su orden; después las demás por nombre. */
export function orderCategories(categories: readonly Category[], kind: CategoryKind): Category[] {
  return orderByDefaults(
    categories.filter((category) => !category.archived && category.kind === kind),
    DEFAULT_CATEGORIES,
  );
}

/** La cuenta más usada entre los últimos 20 movimientos (por fecha), sin archivadas. Empata el orden de `orderAccounts`. */
export function suggestAccountId(
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): string | null {
  const ordered = orderAccounts(accounts);
  const first = ordered[0]?.id ?? null;
  const recent = [...transactions]
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1))
    .slice(0, RECENT_WINDOW);
  const counts = new Map<string, number>();
  for (const tx of recent) {
    const id = tx.source.accountId;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const account of ordered) {
    const count = counts.get(account.id) ?? 0;
    if (count > bestCount) {
      best = account.id;
      bestCount = count;
    }
  }
  return best ?? first;
}

/** Valida en el orden visual: monto, categoría, cuenta. `now` resuelve la fecha `null` (hoy en Buenos Aires). */
export function buildTransactionInput(
  draft: Draft,
  accounts: readonly Account[],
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
  if (draft.categoryId === null) return { ok: false, error: { field: 'category' } };
  const account =
    draft.accountId === null ? undefined : accounts.find((candidate) => candidate.id === draft.accountId);
  if (account === undefined) return { ok: false, error: { field: 'account' } };
  return {
    ok: true,
    input: {
      date: draft.date ?? todayIn(now),
      amountMinor,
      currency: account.currency,
      categoryId: draft.categoryId,
      accountId: account.id,
      note: draft.note,
    },
  };
}
