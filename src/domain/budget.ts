// Presupuestos por categoría (docs/PLAN-F10.md). Puro: no lee el reloj, "hoy" llega como parámetro.
import type { Card } from './card';
import type { Category, CategoryKind } from './category';
import { chargesInPeriod, chargesOf } from './charges';
import { isYearMonth, monthOf } from './dates';
import type { LocalDate, YearMonth } from './dates';
import { ValidationError } from './errors';
import { CURRENCIES, MAX_AMOUNT_MINOR } from './money';
import type { Currency } from './money';
import { monthSummary } from './summary';
import type { Transaction } from './transaction';
import { InvalidEntityError, isRecord, readOneOf, readSafeInt, readString } from './validation';

/** Montos guardados por presupuesto: uno por mes durante 100 años. */
export const MAX_BUDGET_LIMITS = 1200;

/** Una categoría de gasto, o el total del mes (decisión 3). */
export type BudgetScope =
  | { readonly kind: 'category'; readonly categoryId: string }
  | { readonly kind: 'total' };

/** Un monto que vale desde `from` (decisión 2). */
export interface BudgetLimit {
  readonly from: YearMonth;
  /** > 0 y ≤ MAX_AMOUNT_MINOR. */
  readonly amountMinor: number;
}

export interface Budget {
  readonly id: string;
  readonly scope: BudgetScope;
  /** No cambia (decisión 4). */
  readonly currency: Currency;
  /** Por `from` ascendente, sin repetir, entre 1 y MAX_BUDGET_LIMITS. */
  readonly limits: readonly BudgetLimit[];
}

export interface BudgetInput {
  readonly scope: BudgetScope;
  readonly currency: Currency;
  readonly amountMinor: number;
}

/** Bien (menos del 80 %), cerca (desde el 80 %) o llegaste (lo gastado ≥ el tope). Decisión 7. */
export type BudgetLevel = 'ok' | 'near' | 'reached';

export interface BudgetLine {
  readonly budget: Budget;
  /** El tope vigente en el mes. */
  readonly limitMinor: number;
  /** Lo mismo que el Resumen en vista flujo (decisión 5). */
  readonly spentMinor: number;
  /** La parte de lo gastado que son cuotas de compras en más de un pago (decisión 6). */
  readonly installmentsMinor: number;
  /** `limit − spent`; negativo si te pasaste. */
  readonly remainingMinor: number;
  /** Entero, hacia abajo; solo para mostrar. Puede pasar de 100. */
  readonly percent: number;
  readonly level: BudgetLevel;
  /** Solo con una categoría: lo gastado en la otra moneda, que no cuenta (decisión 4). */
  readonly otherCurrencyMinor: number;
}

export interface BudgetAlert {
  /** El mes en que cuenta el movimiento. */
  readonly month: YearMonth;
  /** La línea de la categoría (si tiene tope) y la del total (si tiene tope), en ese orden. */
  readonly lines: readonly BudgetLine[];
  /** Con el movimiento, alguna línea subió de nivel. */
  readonly crossed: boolean;
}

// ---------------------------------------------------------------------------------------------
// Forma de un registro guardado

function parseScope(value: unknown): BudgetScope {
  const entity = 'budget.scope';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const kind = readOneOf(value, entity, 'kind', ['category', 'total'] as const);
  if (kind === 'total') return { ...value, kind };
  return { ...value, kind, categoryId: readString(value, entity, 'categoryId') };
}

function parseLimit(value: unknown): BudgetLimit {
  const entity = 'budget.limit';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const from = readString(value, entity, 'from');
  if (!isYearMonth(from)) throw new InvalidEntityError(entity, 'from');
  return {
    ...value,
    from,
    amountMinor: readSafeInt(value, entity, 'amountMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
  };
}

/**
 * Valida la forma de un registro guardado. Preserva las claves desconocidas del presupuesto, del
 * `scope` y de cada monto. No revisa que la categoría exista (decisión 13).
 */
export function parseBudget(value: unknown): Budget {
  const entity = 'budget';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const rawLimits = value['limits'];
  if (!Array.isArray(rawLimits) || rawLimits.length === 0 || rawLimits.length > MAX_BUDGET_LIMITS) {
    throw new InvalidEntityError(entity, 'limits');
  }
  const limits = rawLimits.map(parseLimit);
  for (let index = 1; index < limits.length; index += 1) {
    const previous = limits[index - 1];
    const current = limits[index];
    if (previous === undefined || current === undefined || previous.from >= current.from) {
      throw new InvalidEntityError(entity, 'limits');
    }
  }
  return {
    ...value,
    id: readString(value, entity, 'id'),
    scope: parseScope(value['scope']),
    currency: readOneOf(value, entity, 'currency', CURRENCIES),
    limits,
  };
}

// ---------------------------------------------------------------------------------------------
// Reglas de negocio

function sameScope(a: BudgetScope, b: BudgetScope): boolean {
  if (a.kind === 'total' || b.kind === 'total') return a.kind === b.kind;
  return a.categoryId === b.categoryId;
}

function checkAmount(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > MAX_AMOUNT_MINOR) {
    throw new ValidationError('invalid-amount');
  }
}

/** Crea un presupuesto con un monto desde el mes de `today`. */
export function createBudget(
  id: string,
  input: BudgetInput,
  budgets: readonly Budget[],
  categories: readonly Category[],
  today: LocalDate,
): Budget {
  if (!(CURRENCIES as readonly string[]).includes(input.currency)) throw new ValidationError('invalid-budget');
  let scope: BudgetScope;
  // La forma llega de la pantalla: se revisa igual, por si llega algo raro.
  const kind: string = input.scope.kind;
  if (input.scope.kind === 'category') {
    const categoryId = input.scope.categoryId;
    const category = categories.find((candidate) => candidate.id === categoryId);
    if (category === undefined || category.kind !== 'expense') throw new ValidationError('invalid-budget');
    if (category.archived) throw new ValidationError('archived-category');
    scope = { kind: 'category', categoryId };
  } else if (kind === 'total') {
    scope = { kind: 'total' };
  } else {
    throw new ValidationError('invalid-budget');
  }
  checkAmount(input.amountMinor);
  if (budgets.some((other) => other.currency === input.currency && sameScope(other.scope, scope))) {
    throw new ValidationError('duplicate-budget');
  }
  return { id, scope, currency: input.currency, limits: [{ from: monthOf(today), amountMinor: input.amountMinor }] };
}

/**
 * El monto pasa a valer desde el mes de `today` (decisión 2). Si el último monto es de este mes, se
 * reemplaza; si es anterior, se agrega uno nuevo; si hay montos posteriores a hoy (el reloj retrocedió),
 * se descartan. Con el mismo monto vigente, devuelve el mismo presupuesto.
 */
export function setBudgetAmount(budget: Budget, amountMinor: number, today: LocalDate): Budget {
  checkAmount(amountMinor);
  const month = monthOf(today);
  const kept = budget.limits.filter((limit) => limit.from < month);
  const current = limitFor(budget, month);
  const last = budget.limits[budget.limits.length - 1];
  if (current === amountMinor && last !== undefined && last.from <= month) return budget;
  const existing = budget.limits.find((limit) => limit.from === month);
  const next: BudgetLimit = existing === undefined ? { from: month, amountMinor } : { ...existing, amountMinor };
  const limits = [...kept, next];
  if (limits.length > MAX_BUDGET_LIMITS) throw new ValidationError('budget-full');
  return { ...budget, limits };
}

// ---------------------------------------------------------------------------------------------
// Cálculos

/** El tope vigente en `month`: el último monto con `from ≤ month`, o `null` si el presupuesto empieza después. */
export function limitFor(budget: Budget, month: YearMonth): number | null {
  let result: number | null = null;
  for (const limit of budget.limits) {
    if (limit.from <= month) result = limit.amountMinor;
  }
  return result;
}

/** Niveles comparando centavos (decisión 7): `spent ≥ limit − ⌊limit / 5⌋` es `spent × 5 ≥ limit × 4` sin desbordar. */
export function budgetLevel(spentMinor: number, limitMinor: number): BudgetLevel {
  if (spentMinor >= limitMinor) return 'reached';
  if (spentMinor >= limitMinor - Math.floor(limitMinor / 5)) return 'near';
  return 'ok';
}

/** `⌊spent × 100 / limit⌋`; con división común si el producto se sale de los enteros seguros. */
export function budgetPercent(spentMinor: number, limitMinor: number): number {
  const scaled = spentMinor * 100;
  if (Number.isSafeInteger(scaled)) return Math.floor(scaled / limitMinor);
  return Math.floor((spentMinor / limitMinor) * 100);
}

const LEVEL_RANK: Record<BudgetLevel, number> = { ok: 0, near: 1, reached: 2 };

function addSafe(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new RangeError('El total se sale de los enteros seguros.');
  return sum;
}

/** 0 = total, 1 = categoría de gasto activa, 2 = archivada, borrada o que no es de gasto. */
function group(budget: Budget, categoryById: ReadonlyMap<string, Category>): number {
  if (budget.scope.kind === 'total') return 0;
  const category = categoryById.get(budget.scope.categoryId);
  if (category === undefined || category.archived || category.kind !== 'expense') return 2;
  return 1;
}

/**
 * Los presupuestos con tope en `month`, en el orden de la pantalla: el total (pesos y después dólares),
 * las categorías de mayor a menor % (a igual %, por nombre) y al final las archivadas o borradas.
 * No lee el reloj. Puede lanzar RangeError si una suma se sale de los enteros seguros.
 */
export function budgetLines(
  month: YearMonth,
  budgets: readonly Budget[],
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
): BudgetLine[] {
  const active = budgets.filter((budget) => limitFor(budget, month) !== null);
  if (active.length === 0) return [];
  const summary = monthSummary(month, transactions, cards, categories, 'flow');
  const kindById = new Map<string, CategoryKind>(categories.map((c) => [c.id, c.kind]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));

  // Cuotas del mes, por moneda: por categoría y en total (solo gastos).
  const installments: Record<Currency, { total: number; byCategory: Map<string, number> }> = {
    ARS: { total: 0, byCategory: new Map() },
    USD: { total: 0, byCategory: new Map() },
  };
  for (const charge of chargesInPeriod(cards, transactions, month)) {
    if (charge.count <= 1) continue;
    const tx = charge.transaction;
    if (kindById.get(tx.categoryId) !== 'expense') continue;
    const bucket = installments[tx.currency];
    bucket.total = addSafe(bucket.total, charge.amountMinor);
    bucket.byCategory.set(tx.categoryId, addSafe(bucket.byCategory.get(tx.categoryId) ?? 0, charge.amountMinor));
  }

  const spentIn = (categoryId: string, currency: Currency): number =>
    summary.byCurrency[currency].byCategory.find((share) => share.categoryId === categoryId)?.amountMinor ?? 0;

  const lines = active.map((budget): BudgetLine => {
    const limitMinor = limitFor(budget, month) ?? 0;
    const other: Currency = budget.currency === 'ARS' ? 'USD' : 'ARS';
    let spentMinor: number;
    let installmentsMinor: number;
    let otherCurrencyMinor = 0;
    if (budget.scope.kind === 'total') {
      spentMinor = summary.byCurrency[budget.currency].expense;
      installmentsMinor = installments[budget.currency].total;
    } else {
      const categoryId = budget.scope.categoryId;
      spentMinor = spentIn(categoryId, budget.currency);
      installmentsMinor = installments[budget.currency].byCategory.get(categoryId) ?? 0;
      otherCurrencyMinor = spentIn(categoryId, other);
    }
    return {
      budget,
      limitMinor,
      spentMinor,
      installmentsMinor,
      remainingMinor: limitMinor - spentMinor,
      percent: budgetPercent(spentMinor, limitMinor),
      level: budgetLevel(spentMinor, limitMinor),
      otherCurrencyMinor,
    };
  });

  const nameOf = (line: BudgetLine): string =>
    line.budget.scope.kind === 'category' ? (categoryById.get(line.budget.scope.categoryId)?.name ?? '') : '';
  return lines.sort((a, b) => {
    const groupA = group(a.budget, categoryById);
    const groupB = group(b.budget, categoryById);
    if (groupA !== groupB) return groupA - groupB;
    if (groupA === 0) return CURRENCIES.indexOf(a.budget.currency) - CURRENCIES.indexOf(b.budget.currency);
    if (a.percent !== b.percent) return b.percent - a.percent;
    const byName = nameOf(a).localeCompare(nameOf(b), 'es');
    if (byName !== 0) return byName;
    return CURRENCIES.indexOf(a.budget.currency) - CURRENCIES.indexOf(b.budget.currency);
  });
}

/** El mes en que cuenta un movimiento en la vista flujo: el de su fecha, o el de su primer cargo con tarjeta. */
export function flowMonthOf(tx: Transaction, cards: readonly Card[]): YearMonth | null {
  if (tx.source.kind !== 'card') return monthOf(tx.date);
  const cardId = tx.source.cardId;
  const card = cards.find((candidate) => candidate.id === cardId);
  // Una tarjeta inexistente suma por fecha, como en el Resumen.
  if (card === undefined) return monthOf(tx.date);
  return chargesOf(card, tx)[0]?.period ?? null;
}

/**
 * Para el aviso de Cargar (decisión 9): las líneas de la categoría y del total que toca un movimiento
 * recién guardado (que ya está en `transactions`). `null` si no es un gasto o si no hay topes que lo toquen.
 * Puede lanzar RangeError si una suma se sale de los enteros seguros.
 */
export function budgetAlert(
  tx: Transaction,
  budgets: readonly Budget[],
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
): BudgetAlert | null {
  const category = categories.find((candidate) => candidate.id === tx.categoryId);
  if (category === undefined || category.kind !== 'expense') return null;
  const month = flowMonthOf(tx, cards);
  if (month === null) return null;
  const touched = budgets.filter(
    (budget) =>
      budget.currency === tx.currency &&
      (budget.scope.kind === 'total' || budget.scope.categoryId === tx.categoryId) &&
      limitFor(budget, month) !== null,
  );
  if (touched.length === 0) return null;
  const order = (budget: Budget): number => (budget.scope.kind === 'category' ? 0 : 1);
  const sorted = [...touched].sort((a, b) => order(a) - order(b));
  const after = budgetLines(month, sorted, transactions, cards, categories);
  const before = budgetLines(
    month,
    sorted,
    transactions.filter((other) => other.id !== tx.id),
    cards,
    categories,
  );
  const lines = sorted.flatMap((budget) => after.filter((line) => line.budget === budget));
  const crossed = lines.some((line) => {
    const previous = before.find((candidate) => candidate.budget === line.budget);
    return previous !== undefined && LEVEL_RANK[line.level] > LEVEL_RANK[previous.level];
  });
  return { month, lines, crossed };
}

/** Lo que suman los topes por categoría de una moneda en `month` (para el aviso de la decisión 3). */
export function categoryLimitsSum(budgets: readonly Budget[], currency: Currency, month: YearMonth): number {
  let sum = 0;
  for (const budget of budgets) {
    if (budget.currency !== currency || budget.scope.kind !== 'category') continue;
    sum = addSafe(sum, limitFor(budget, month) ?? 0);
  }
  return sum;
}
