import type { Budget } from './budget';
import { creditsUseCategory } from './credit';
import type { Credit } from './credit';
import { rulesUse } from './recurring';
import type { RecurringRule } from './recurring';
import { ValidationError } from './errors';
import type { Transaction } from './transaction';
import {
  isRecord,
  InvalidEntityError,
  nameKey,
  normalizeIcon,
  normalizeName,
  readBoolean,
  readOneOf,
  readString,
} from './validation';

export const CATEGORY_KINDS = ['expense', 'income'] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

/** `kind` es inmutable: no hay operación para cambiarlo. */
export interface Category {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly kind: CategoryKind;
  readonly archived: boolean;
}

export interface CategoryInput {
  readonly name: string;
  readonly icon: string;
  readonly kind: CategoryKind;
}

/** Valida la forma de un registro guardado. Preserva las claves desconocidas. */
export function parseCategory(value: unknown): Category {
  if (!isRecord(value)) throw new InvalidEntityError('category', 'root');
  return {
    ...value,
    id: readString(value, 'category', 'id'),
    name: readString(value, 'category', 'name'),
    icon: readString(value, 'category', 'icon'),
    kind: readOneOf(value, 'category', 'kind', CATEGORY_KINDS),
    archived: readBoolean(value, 'category', 'archived'),
  };
}

function assertUniqueName(
  name: string,
  kind: CategoryKind,
  existing: readonly Category[],
  exceptId: string | undefined,
): void {
  const key = nameKey(name);
  const taken = existing.some(
    (other) =>
      !other.archived && other.id !== exceptId && other.kind === kind && nameKey(other.name) === key,
  );
  if (taken) throw new ValidationError('duplicate-name');
}

export function createCategory(
  id: string,
  input: CategoryInput,
  existing: readonly Category[],
): Category {
  const name = normalizeName(input.name);
  const icon = normalizeIcon(input.icon);
  assertUniqueName(name, input.kind, existing, undefined);
  return { id, name, icon, kind: input.kind, archived: false };
}

export function renameCategory(
  category: Category,
  rawName: string,
  existing: readonly Category[],
): Category {
  const name = normalizeName(rawName);
  if (!category.archived) assertUniqueName(name, category.kind, existing, category.id);
  return { ...category, name };
}

export function archiveCategory(category: Category): Category {
  return { ...category, archived: true };
}

/** Una categoría referenciada por movimientos, reglas recurrentes o presupuestos (F10) no se borra: se archiva. */
export function assertCanDeleteCategory(
  id: string,
  transactions: readonly Transaction[],
  rules: readonly RecurringRule[] = [],
  budgets: readonly Budget[] = [],
  credits: readonly Credit[] = [],
): void {
  if (transactions.some((tx) => tx.categoryId === id)) throw new ValidationError('in-use');
  if (rulesUse(rules, (t) => t.categoryId === id)) throw new ValidationError('in-use');
  if (budgets.some((budget) => budget.scope.kind === 'category' && budget.scope.categoryId === id)) {
    throw new ValidationError('in-use');
  }
  if (creditsUseCategory(credits, id)) throw new ValidationError('in-use');
}
