import type { Account } from './account';
import type { Card } from './card';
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

export type TransactionSource =
  | { readonly kind: 'account'; readonly accountId: string }
  | { readonly kind: 'card'; readonly cardId: string; readonly installments: number }; // 1 = un pago

/** Máximo de cuotas de una compra con tarjeta. */
export const MAX_INSTALLMENTS = 72;

/** Siempre `amountMinor > 0`: gasto o ingreso lo define `Category.kind`. */
export interface Transaction {
  readonly id: string;
  readonly date: LocalDate;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly categoryId: string;
  readonly note: string;
  readonly source: TransactionSource;
  /** La regla recurrente que lo cargó (F5). Opcional: los movimientos comunes no lo tienen. */
  readonly recurringRuleId?: string;
  /** El crédito cuya cuota paga (F11, D4). Va junto con `creditInstallment`. */
  readonly creditId?: string;
  /** El número de la (primera) cuota que paga, 1..72. Va junto con `creditId`. */
  readonly creditInstallment?: number;
}

export interface TransactionInput {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly categoryId: string;
  readonly source: TransactionSource;
  readonly note: string;
}

export interface TransactionContext {
  readonly accounts: readonly Account[];
  readonly cards: readonly Card[];
  readonly categories: readonly Category[];
}

/** Valida la fuente de un registro guardado (movimiento o plantilla de una regla). Preserva las claves desconocidas. */
export function parseTransactionSource(source: Record<string, unknown>): TransactionSource {
  const kind = readOneOf(source, 'transaction.source', 'kind', ['account', 'card'] as const);
  if (kind === 'account') {
    return { ...source, kind, accountId: readString(source, 'transaction.source', 'accountId') };
  }
  return {
    ...source,
    kind,
    cardId: readString(source, 'transaction.source', 'cardId'),
    // Un registro de F4a no trae cuotas: vale un pago.
    installments:
      source['installments'] === undefined
        ? 1
        : readSafeInt(source, 'transaction.source', 'installments', { min: 1, max: MAX_INSTALLMENTS }),
  };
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
  if (Object.hasOwn(value, 'recurringRuleId')) {
    if (readString(value, 'transaction', 'recurringRuleId') === '') {
      throw new InvalidEntityError('transaction', 'recurringRuleId');
    }
  }
  const hasCredit = Object.hasOwn(value, 'creditId');
  if (hasCredit !== Object.hasOwn(value, 'creditInstallment')) throw new InvalidEntityError('transaction', 'creditId');
  if (hasCredit) {
    if (readString(value, 'transaction', 'creditId') === '') throw new InvalidEntityError('transaction', 'creditId');
    readSafeInt(value, 'transaction', 'creditInstallment', { min: 1, max: MAX_INSTALLMENTS });
  }
  return {
    ...value,
    id: readString(value, 'transaction', 'id'),
    date,
    amountMinor: readSafeInt(value, 'transaction', 'amountMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
    currency: readOneOf(value, 'transaction', 'currency', CURRENCIES),
    categoryId: readString(value, 'transaction', 'categoryId'),
    note: readString(value, 'transaction', 'note'),
    source: parseTransactionSource(source),
  };
}

interface Checked {
  readonly date: LocalDate;
  readonly note: string;
}

/** Con cuenta, la moneda es la de la cuenta; con tarjeta vale cualquier moneda. */
function checkSource(
  input: TransactionInput,
  ctx: TransactionContext,
  prev: Transaction | undefined,
): void {
  const source = input.source;
  if (source.kind === 'account') {
    const account = ctx.accounts.find((candidate) => candidate.id === source.accountId);
    if (account === undefined) throw new ValidationError('unknown-account');
    const changed =
      prev === undefined || prev.source.kind !== 'account' || prev.source.accountId !== source.accountId;
    if (account.archived && changed) throw new ValidationError('archived-account');
    if (input.currency !== account.currency) throw new ValidationError('currency-mismatch');
    return;
  }
  if (
    !Number.isSafeInteger(source.installments) ||
    source.installments < 1 ||
    source.installments > MAX_INSTALLMENTS ||
    input.amountMinor < source.installments
  ) {
    throw new ValidationError('invalid-installments');
  }
  const card = ctx.cards.find((candidate) => candidate.id === source.cardId);
  if (card === undefined) throw new ValidationError('unknown-card');
  const changed = prev === undefined || prev.source.kind !== 'card' || prev.source.cardId !== source.cardId;
  if (card.archived && changed) throw new ValidationError('archived-card');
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

  checkSource(input, ctx, prev);
  const category = ctx.categories.find((candidate) => candidate.id === input.categoryId);
  if (category === undefined) throw new ValidationError('unknown-category');

  // Lo archivado no se elige para movimientos nuevos ni al cambiar la referencia;
  // un movimiento que ya lo referencia se puede editar sin cambiarla.
  const categoryChanged = prev === undefined || prev.categoryId !== input.categoryId;
  if (category.archived && categoryChanged) throw new ValidationError('archived-category');
  return { date, note };
}

/** Con el mismo `kind` conserva las claves desconocidas; si cambia, usa solo la fuente nueva. */
function mergeSource(prev: TransactionSource, next: TransactionSource): TransactionSource {
  if (prev.kind === 'account' && next.kind === 'account') return { ...prev, ...next };
  if (prev.kind === 'card' && next.kind === 'card') return { ...prev, ...next };
  return { ...next };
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
    source: { ...input.source },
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
    source: mergeSource(prev.source, input.source),
  };
}
