import type { Account } from './account';
import type { Category } from './category';
import { InvalidDateError, parseLocalDate } from './dates';
import type { LocalDate } from './dates';
import { ValidationError } from './errors';
import { CURRENCIES, MAX_AMOUNT_MINOR } from './money';
import type { Currency } from './money';
import {
  InvalidEntityError,
  MAX_NOTE_CODEPOINTS,
  codePointLength,
  isRecord,
  readOneOf,
  readSafeInt,
  readString,
} from './validation';

/** Siempre `amountMinor > 0`: gasto o ingreso lo define `Category.kind`. */
export interface Transaction {
  readonly id: string;
  readonly date: LocalDate;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly categoryId: string;
  readonly note: string;
  readonly source: { readonly kind: 'account'; readonly accountId: string };
}

export interface TransactionInput {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly categoryId: string;
  readonly accountId: string;
  readonly note: string;
}

export interface TransactionContext {
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
}

/** Valida la forma de un registro guardado. Preserva las claves desconocidas (también en `source`). */
export function parseTransaction(value: unknown): Transaction {
  if (!isRecord(value)) throw new InvalidEntityError('transaction', 'root');
  const source = value['source'];
  if (!isRecord(source)) throw new InvalidEntityError('transaction', 'source');
  let date: LocalDate;
  try {
    date = parseLocalDate(readString(value, 'transaction', 'date'));
  } catch (error) {
    if (error instanceof InvalidDateError) throw new InvalidEntityError('transaction', 'date');
    throw error;
  }
  return {
    ...value,
    id: readString(value, 'transaction', 'id'),
    date,
    amountMinor: readSafeInt(value, 'transaction', 'amountMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
    currency: readOneOf(value, 'transaction', 'currency', CURRENCIES),
    categoryId: readString(value, 'transaction', 'categoryId'),
    note: readString(value, 'transaction', 'note'),
    source: {
      ...source,
      kind: readOneOf(source, 'transaction.source', 'kind', ['account'] as const),
      accountId: readString(source, 'transaction.source', 'accountId'),
    },
  };
}

interface Checked {
  readonly date: LocalDate;
  readonly note: string;
}

function check(
  input: TransactionInput,
  ctx: TransactionContext,
  prev: Transaction | undefined,
): Checked {
  if (
    !Number.isSafeInteger(input.amountMinor) ||
    input.amountMinor < 1 ||
    input.amountMinor > MAX_AMOUNT_MINOR
  ) {
    throw new ValidationError('invalid-amount');
  }
  let date: LocalDate;
  try {
    date = parseLocalDate(input.date);
  } catch (error) {
    if (error instanceof InvalidDateError) throw new ValidationError('invalid-date');
    throw error;
  }
  const note = input.note.trim();
  if (codePointLength(note) > MAX_NOTE_CODEPOINTS) throw new ValidationError('note-too-long');

  const account = ctx.accounts.find((candidate) => candidate.id === input.accountId);
  if (account === undefined) throw new ValidationError('unknown-account');
  const category = ctx.categories.find((candidate) => candidate.id === input.categoryId);
  if (category === undefined) throw new ValidationError('unknown-category');

  // Lo archivado no se elige para movimientos nuevos ni al cambiar la referencia;
  // un movimiento que ya lo referencia se puede editar sin cambiarla.
  const accountChanged = prev === undefined || prev.source.accountId !== input.accountId;
  const categoryChanged = prev === undefined || prev.categoryId !== input.categoryId;
  if (account.archived && accountChanged) throw new ValidationError('archived-account');
  if (category.archived && categoryChanged) throw new ValidationError('archived-category');
  if (input.currency !== account.currency) throw new ValidationError('currency-mismatch');
  return { date, note };
}

export function createTransaction(
  id: string,
  input: TransactionInput,
  ctx: TransactionContext,
): Transaction {
  const { date, note } = check(input, ctx, undefined);
  return {
    id,
    date,
    amountMinor: input.amountMinor,
    currency: input.currency,
    categoryId: input.categoryId,
    note,
    source: { kind: 'account', accountId: input.accountId },
  };
}

export function updateTransaction(
  prev: Transaction,
  input: TransactionInput,
  ctx: TransactionContext,
): Transaction {
  const { date, note } = check(input, ctx, prev);
  return {
    ...prev,
    date,
    amountMinor: input.amountMinor,
    currency: input.currency,
    categoryId: input.categoryId,
    note,
    source: { ...prev.source, kind: 'account', accountId: input.accountId },
  };
}
