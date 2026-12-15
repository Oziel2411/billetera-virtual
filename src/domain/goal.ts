// Objetivos de ahorro (docs/PLAN-F6.md). Puro: no lee el reloj, "hoy" llega como parámetro.
import { compareDates, dateIn, isLocalDate, isYearMonth, monthOf, monthsBetween, shiftMonth } from './dates';
import type { LocalDate, YearMonth } from './dates';
import { ValidationError } from './errors';
import { CURRENCIES, MAX_AMOUNT_MINOR } from './money';
import type { Currency } from './money';
import {
  InvalidEntityError,
  MAX_NOTE_CODEPOINTS,
  codePointLength,
  isRecord,
  nameKey,
  normalizeName,
  readBoolean,
  readOneOf,
  readSafeInt,
  readString,
} from './validation';

/** Aporte o retiro (decisión 7). */
export const GOAL_MOVEMENT_KINDS = ['deposit', 'withdrawal'] as const;
export type GoalMovementKind = (typeof GOAL_MOVEMENT_KINDS)[number];

/** Tope de movimientos por objetivo: con uno por mes, más de 80 años. */
export const MAX_GOAL_MOVEMENTS = 1000;

/** La nota del aporte de "Ya tenés ahorrado". */
export const INITIAL_NOTE = 'Lo que ya tenía';

export interface GoalMovement {
  readonly id: string;
  readonly kind: GoalMovementKind;
  /** Hasta hoy. */
  readonly date: LocalDate;
  /** > 0; el signo lo da `kind`. */
  readonly amountMinor: number;
  /** '' si no hay. */
  readonly note: string;
}

export interface Goal {
  readonly id: string;
  /** Obligatorio, ≤ 40 caracteres, único entre los activos. */
  readonly name: string;
  readonly currency: Currency;
  readonly targetMinor: number;
  /** Un mes: "para junio 2027" es hasta el último día de junio. Sin fecha, no hay aporte mensual. */
  readonly deadline?: YearMonth;
  /** "Terminados" (decisión 6). */
  readonly archived: boolean;
  /** Los aportes y retiros (decisión 2), en el orden en que se cargaron. */
  readonly movements: readonly GoalMovement[];
}

export interface GoalInput {
  readonly name: string;
  readonly currency: Currency;
  readonly targetMinor: number;
  /** `YYYY-MM`, o `null` sin fecha. */
  readonly deadline: string | null;
}

export interface GoalMovementInput {
  readonly kind: GoalMovementKind;
  readonly amountMinor: number;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly note: string;
}

export type GoalStatus = 'done' | 'no-deadline' | 'overdue' | 'active';

export interface GoalProgress {
  /** Aportes − retiros. */
  readonly savedMinor: number;
  /** max(monto − ahorrado, 0). */
  readonly remainingMinor: number;
  /** Entero, hacia abajo; puede pasar de 100. */
  readonly percent: number;
  readonly status: GoalStatus;
  /** Meses que faltan, contando el actual. Solo con `active`. */
  readonly monthsLeft: number | null;
  /** El aporte mensual necesario. Solo con `active`. */
  readonly monthlyMinor: number | null;
  /** Lo neto aportado este mes; negativo si se retiró más de lo que se aportó. */
  readonly thisMonthMinor: number;
}

// ---------------------------------------------------------------------------------------------
// Forma de un registro guardado

function parseMovement(value: unknown): GoalMovement {
  const entity = 'goal.movement';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const date = readString(value, entity, 'date');
  if (!isLocalDate(date)) throw new InvalidEntityError(entity, 'date');
  return {
    ...value,
    id: readString(value, entity, 'id'),
    kind: readOneOf(value, entity, 'kind', GOAL_MOVEMENT_KINDS),
    date,
    amountMinor: readSafeInt(value, entity, 'amountMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
    note: readString(value, entity, 'note'),
  };
}

/**
 * Valida la forma de un registro guardado. Preserva las claves desconocidas, del objetivo y de cada
 * movimiento. No revalida reglas de negocio: un objetivo puede estar vencido o pasado del monto.
 */
export function parseGoal(value: unknown): Goal {
  const entity = 'goal';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const rawMovements = value['movements'];
  if (!Array.isArray(rawMovements)) throw new InvalidEntityError(entity, 'movements');
  const movements = rawMovements.map(parseMovement);
  if (new Set(movements.map((movement) => movement.id)).size !== movements.length) {
    throw new InvalidEntityError(entity, 'movements');
  }
  let deadline: YearMonth | undefined;
  if (Object.hasOwn(value, 'deadline')) {
    const raw = value['deadline'];
    if (typeof raw !== 'string' || !isYearMonth(raw)) throw new InvalidEntityError(entity, 'deadline');
    deadline = raw;
  }
  return {
    ...value,
    id: readString(value, entity, 'id'),
    name: readString(value, entity, 'name'),
    currency: readOneOf(value, entity, 'currency', CURRENCIES),
    targetMinor: readSafeInt(value, entity, 'targetMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
    ...(deadline === undefined ? {} : { deadline }),
    archived: readBoolean(value, entity, 'archived'),
    movements,
  };
}

// ---------------------------------------------------------------------------------------------
// Reglas de negocio

function checkAmount(amountMinor: number): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > MAX_AMOUNT_MINOR) {
    throw new ValidationError('invalid-amount');
  }
  return amountMinor;
}

function checkCurrency(currency: string): Currency {
  const found = CURRENCIES.find((code) => code === currency);
  if (found === undefined) throw new ValidationError('invalid-goal');
  return found;
}

/** Un mes válido igual o posterior al de hoy; `null` es "sin fecha". */
function checkDeadline(text: string | null, today: LocalDate): YearMonth | undefined {
  if (text === null) return undefined;
  if (!isYearMonth(text) || text < monthOf(today)) throw new ValidationError('invalid-goal');
  return text;
}

function assertUniqueName(name: string, goals: readonly Goal[], exceptId: string | undefined): void {
  const key = nameKey(name);
  if (goals.some((other) => !other.archived && other.id !== exceptId && nameKey(other.name) === key)) {
    throw new ValidationError('duplicate-name');
  }
}

/** Copia sin `deadline` y, si hay, con la nueva. Conserva las claves desconocidas. */
function withDeadline(goal: Goal, deadline: YearMonth | undefined): Goal {
  const copy: { -readonly [K in keyof Goal]: Goal[K] } = { ...goal };
  delete copy.deadline;
  return deadline === undefined ? copy : { ...copy, deadline };
}

function signed(movement: GoalMovement): number {
  return movement.kind === 'deposit' ? movement.amountMinor : -movement.amountMinor;
}

/**
 * Lo ahorrado nunca es negativo en ninguna fecha, ni pasa de `MAX_AMOUNT_MINOR`. Se recorre por
 * fecha y, en el mismo día, los aportes primero (docs/PLAN-F6.md §1).
 */
function checkBalances(movements: readonly GoalMovement[]): void {
  const ordered = [...movements].sort(
    (a, b) => compareDates(a.date, b.date) || (a.kind === b.kind ? 0 : a.kind === 'deposit' ? -1 : 1),
  );
  let balance = 0;
  for (const movement of ordered) {
    balance += signed(movement);
    if (balance < 0) throw new ValidationError('goal-overdrawn');
    if (balance > MAX_AMOUNT_MINOR) throw new ValidationError('invalid-amount');
  }
}

export function createGoal(id: string, input: GoalInput, goals: readonly Goal[], today: LocalDate): Goal {
  const name = normalizeName(input.name);
  assertUniqueName(name, goals, undefined);
  const currency = checkCurrency(input.currency);
  const targetMinor = checkAmount(input.targetMinor);
  const deadline = checkDeadline(input.deadline, today);
  return {
    id,
    name,
    currency,
    targetMinor,
    ...(deadline === undefined ? {} : { deadline }),
    archived: false,
    movements: [],
  };
}

/**
 * Nombre, monto y fecha se editan siempre; la moneda, solo sin movimientos. La fecha se valida solo
 * si cambió: así se puede renombrar un objetivo vencido sin tocarle la fecha.
 */
export function updateGoal(prev: Goal, input: GoalInput, goals: readonly Goal[], today: LocalDate): Goal {
  const name = normalizeName(input.name);
  if (!prev.archived) assertUniqueName(name, goals, prev.id);
  const currency = checkCurrency(input.currency);
  if (currency !== prev.currency && prev.movements.length > 0) throw new ValidationError('invalid-goal');
  const targetMinor = checkAmount(input.targetMinor);
  const deadline = input.deadline === (prev.deadline ?? null) ? prev.deadline : checkDeadline(input.deadline, today);
  return withDeadline({ ...prev, name, currency, targetMinor }, deadline);
}

/** Un aporte o un retiro. El retiro no puede dejar lo ahorrado por debajo de 0 en ninguna fecha. */
export function addMovement(goal: Goal, id: string, input: GoalMovementInput, today: LocalDate): Goal {
  if (goal.archived) throw new ValidationError('archived-goal');
  if (goal.movements.length >= MAX_GOAL_MOVEMENTS) throw new ValidationError('goal-full');
  const kind = GOAL_MOVEMENT_KINDS.find((option) => option === input.kind);
  if (kind === undefined) throw new ValidationError('invalid-goal');
  const amountMinor = checkAmount(input.amountMinor);
  if (!isLocalDate(input.date) || compareDates(input.date, today) > 0) throw new ValidationError('invalid-date');
  const note = input.note.trim();
  if (codePointLength(note) > MAX_NOTE_CODEPOINTS) throw new ValidationError('note-too-long');
  const movements = [...goal.movements, { id, kind, date: input.date, amountMinor, note }];
  checkBalances(movements);
  return { ...goal, movements };
}

/** Borra un movimiento. `goal-overdrawn` si sin él algún retiro queda sin cubrir. */
export function removeMovement(goal: Goal, movementId: string): Goal {
  if (!goal.movements.some((movement) => movement.id === movementId)) throw new ValidationError('not-found');
  const movements = goal.movements.filter((movement) => movement.id !== movementId);
  checkBalances(movements);
  return { ...goal, movements };
}

export function archiveGoal(goal: Goal): Goal {
  return { ...goal, archived: true };
}

/** Reactivar: el nombre no puede chocar con un objetivo activo. */
export function unarchiveGoal(goal: Goal, goals: readonly Goal[]): Goal {
  assertUniqueName(goal.name, goals, goal.id);
  return { ...goal, archived: false };
}

/** El último día del mes anterior a `today`: la fecha del aporte de "Ya tenés ahorrado". */
export function initialDepositDate(today: LocalDate): LocalDate {
  const previous = shiftMonth(monthOf(today), -1);
  const date = previous === null ? null : dateIn(previous, 31);
  return date ?? today;
}

// ---------------------------------------------------------------------------------------------
// Cálculos (docs/PLAN-F6.md §2)

function safeAdd(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new RangeError('La suma se sale de los enteros seguros.');
  return sum;
}

/** ⌊a / b⌋ con enteros (a ≥ 0, b > 0), sin dividir con coma. */
function divFloor(a: number, b: number): number {
  return (a - (a % b)) / b;
}

/**
 * El aporte mensual (decisión 5): ⌈ lo que falta / meses ⌉ a unidades enteras (pesos o dólares),
 * sin pasar de lo que falta. Hacia arriba, porque aportándolo todos los meses se tiene que llegar.
 */
export function monthlyNeeded(remainingMinor: number, months: number): number {
  if (!Number.isSafeInteger(remainingMinor) || !Number.isSafeInteger(months) || months < 1) {
    throw new RangeError('Monto o meses inválidos.');
  }
  if (remainingMinor <= 0) return 0;
  const unit = months * 100;
  const units = divFloor(remainingMinor + unit - 1, unit);
  return Math.min(remainingMinor, units * 100);
}

/**
 * El avance de un objetivo hoy. El aporte mensual sale de lo ahorrado hasta fin del mes pasado, así
 * no cambia con cada aporte del mes (decisión 4). Puede lanzar RangeError si una suma desborda.
 */
export function goalProgress(goal: Goal, today: LocalDate): GoalProgress {
  const current = monthOf(today);
  let saved = 0;
  let before = 0;
  for (const movement of goal.movements) {
    saved = safeAdd(saved, signed(movement));
    if (monthOf(movement.date) < current) before = safeAdd(before, signed(movement));
  }
  const target = goal.targetMinor;
  const remainingMinor = saved >= target ? 0 : target - saved;
  const scaled = saved * 100;
  if (!Number.isSafeInteger(scaled)) throw new RangeError('El porcentaje se sale de los enteros seguros.');
  const percent = saved <= 0 ? 0 : divFloor(scaled, target);
  const thisMonthMinor = saved - before;
  const base = { savedMinor: saved, remainingMinor, percent, thisMonthMinor };

  if (saved >= target) return { ...base, status: 'done', monthsLeft: null, monthlyMinor: null };
  if (goal.deadline === undefined) return { ...base, status: 'no-deadline', monthsLeft: null, monthlyMinor: null };
  if (goal.deadline < current) return { ...base, status: 'overdue', monthsLeft: null, monthlyMinor: null };
  const monthsLeft = monthsBetween(current, goal.deadline) + 1;
  const missing = target - before;
  // Si lo de antes ya llegaba al monto, es porque este mes se retiró: se usa lo que falta hoy.
  const monthlyMinor = monthlyNeeded(missing > 0 ? missing : remainingMinor, monthsLeft);
  return { ...base, status: 'active', monthsLeft, monthlyMinor };
}

/** El orden de la lista: por fecha (los sin fecha al final) y después por nombre. */
export function compareGoals(a: Goal, b: Goal): number {
  if (a.deadline !== b.deadline) {
    if (a.deadline === undefined) return 1;
    if (b.deadline === undefined) return -1;
    return a.deadline < b.deadline ? -1 : 1;
  }
  return a.name.localeCompare(b.name, 'es') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Lo ahorrado en los objetivos dados, por moneda. Nunca suma monedas. Puede lanzar RangeError. */
export function savedByCurrency(goals: readonly Goal[]): Record<Currency, number> {
  const totals: Record<Currency, number> = { ARS: 0, USD: 0 };
  for (const goal of goals) {
    for (const movement of goal.movements) {
      totals[goal.currency] = safeAdd(totals[goal.currency], signed(movement));
    }
  }
  return totals;
}

