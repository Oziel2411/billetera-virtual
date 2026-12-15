import { rulesUse } from './recurring';
import type { RecurringRule } from './recurring';
import { ValidationError } from './errors';
import { CURRENCIES } from './money';
import type { Currency } from './money';
import type { Transaction } from './transaction';
import {
  isRecord,
  InvalidEntityError,
  nameKey,
  normalizeName,
  readBoolean,
  readOneOf,
  readString,
} from './validation';

export const ACCOUNT_TYPES = ['cash', 'bank', 'wallet'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export interface Account {
  readonly id: string;
  readonly name: string;
  readonly type: AccountType;
  readonly currency: Currency;
  readonly archived: boolean;
}

export interface AccountInput {
  readonly name: string;
  readonly type: AccountType;
  readonly currency: Currency;
}

/** Valida la forma de un registro guardado. Preserva las claves desconocidas. */
export function parseAccount(value: unknown): Account {
  if (!isRecord(value)) throw new InvalidEntityError('account', 'root');
  return {
    ...value,
    id: readString(value, 'account', 'id'),
    name: readString(value, 'account', 'name'),
    type: readOneOf(value, 'account', 'type', ACCOUNT_TYPES),
    currency: readOneOf(value, 'account', 'currency', CURRENCIES),
    archived: readBoolean(value, 'account', 'archived'),
  };
}

function assertUniqueName(name: string, existing: readonly Account[], exceptId: string | undefined): void {
  const key = nameKey(name);
  const taken = existing.some(
    (other) => !other.archived && other.id !== exceptId && nameKey(other.name) === key,
  );
  if (taken) throw new ValidationError('duplicate-name');
}

export function createAccount(id: string, input: AccountInput, existing: readonly Account[]): Account {
  const name = normalizeName(input.name);
  assertUniqueName(name, existing, undefined);
  return { id, name, type: input.type, currency: input.currency, archived: false };
}

export function renameAccount(account: Account, rawName: string, existing: readonly Account[]): Account {
  const name = normalizeName(rawName);
  if (!account.archived) assertUniqueName(name, existing, account.id);
  return { ...account, name };
}

export function archiveAccount(account: Account): Account {
  return { ...account, archived: true };
}

/** Una cuenta referenciada por movimientos o por reglas recurrentes no se borra: se archiva. */
export function assertCanDeleteAccount(
  id: string,
  transactions: readonly Transaction[],
  rules: readonly RecurringRule[] = [],
): void {
  if (transactions.some((tx) => tx.source.kind === 'account' && tx.source.accountId === id)) throw new ValidationError('in-use');
  if (rulesUse(rules, (t) => t.source.kind === 'account' && t.source.accountId === id)) throw new ValidationError('in-use');
}
