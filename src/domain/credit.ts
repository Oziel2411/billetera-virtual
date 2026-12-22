// Créditos: compras en cuotas sin tarjeta, como Mercado Crédito (docs/PLAN-F11.md, D1 a D9). Puro: no lee el reloj.
// La compra no crea un gasto: cada cuota pagada crea uno (o se vincula a uno), con `creditId` (D2 y D4).
import type { Account } from './account';
import type { Category } from './category';
import type { ImportRow } from './import-row';
import { compareDates, dateIn, daysBetween, isLocalDate, monthOf, parseLocalDate, shiftMonth } from './dates';
import type { LocalDate } from './dates';
import { DEFAULT_ACCOUNTS } from './defaults';
import { ValidationError } from './errors';
import { installmentAmounts } from './charges';
import { CURRENCIES, MAX_AMOUNT_MINOR, isCurrency } from './money';
import type { Currency } from './money';
import { SIMILAR_DAYS } from './recurring';
import { MAX_INSTALLMENTS, createTransaction } from './transaction';
import type { Transaction, TransactionContext } from './transaction';
import {
  InvalidEntityError,
  MAX_NOTE_CODEPOINTS,
  codePointLength,
  isRecord,
  normalizeName,
  readOneOf,
  readSafeInt,
  readString,
} from './validation';

/** Cuotas por crédito: las mismas que una compra con tarjeta. */
export const MAX_CREDIT_INSTALLMENTS = MAX_INSTALLMENTS;
/** El proveedor por defecto (D1). */
export const DEFAULT_CREDIT_PROVIDER = 'Mercado Crédito';
/** Hasta cuántos años atrás puede ser la fecha de compra. */
export const MAX_PURCHASE_BACK_YEARS = 10;
/** Días de margen para reconocer la compra en el CSV o un gasto ya cargado (D9). */
export const CREDIT_MATCH_DAYS = 1;
/** La cuenta "Mercado Pago" de las cuentas por defecto: la usan el import (F9) y los créditos (D4). */
export const MP_ACCOUNT_ID: string | null = DEFAULT_ACCOUNTS.find((account) => account.name === 'Mercado Pago')?.id ?? null;

/**
 * Cómo se pagó una cuota.
 * - `transaction`: con un gasto. `linked` si se vinculó a uno que ya existía ("Ya está cargado", D5); si no, la app lo creó.
 * - `none`: "Marcar sin movimiento" (D5).
 */
export type InstallmentPayment =
  | { readonly kind: 'transaction'; readonly date: LocalDate; readonly transactionId: string; readonly linked?: true }
  | { readonly kind: 'none'; readonly date: LocalDate };

export interface CreditInstallment {
  /** 1..n, en orden. */
  readonly number: number;
  /** Corregible mientras no esté pagada (D3). */
  readonly due: LocalDate;
  /** > 0 y ≤ MAX_AMOUNT_MINOR. */
  readonly amountMinor: number;
  readonly payment?: InstallmentPayment;
}

export interface Credit {
  readonly id: string;
  /** "Mercado Crédito" por defecto; normalizado como un nombre. */
  readonly provider: string;
  /** Qué compraste. Puede ser vacía: se muestra el nombre de la categoría. */
  readonly description: string;
  /** De gasto. */
  readonly categoryId: string;
  readonly currency: Currency;
  readonly purchaseDate: LocalDate;
  /** Precio de contado, para el costo financiero (D7). */
  readonly cashPriceMinor?: number;
  /** Entre 1 y 72, numeradas 1..n, con vencimientos estrictamente crecientes. */
  readonly installments: readonly CreditInstallment[];
  /** La última cuenta con la que se pagó: una preferencia, no se valida que exista (D4). */
  readonly lastAccountId?: string;
}

/** El monto: el de cada cuota o el total, que se reparte con el resto en la primera (D3). */
export type CreditAmountInput =
  | { readonly kind: 'installment'; readonly amountMinor: number }
  | { readonly kind: 'total'; readonly amountMinor: number };

export interface CreditInput {
  readonly provider: string;
  readonly description: string;
  readonly categoryId: string;
  readonly currency: Currency;
  /** `YYYY-MM-DD`. */
  readonly purchaseDate: string;
  readonly cashPriceMinor?: number;
  readonly count: number;
  readonly amount: CreditAmountInput;
  /** `YYYY-MM-DD`: obligatoria, la que muestra el proveedor (D3). */
  readonly firstDue: string;
}

export interface CreditEditInput {
  readonly provider: string;
  readonly description: string;
  readonly categoryId: string;
  /** `null` lo quita. */
  readonly cashPriceMinor: number | null;
}

export interface InstallmentEditInput {
  /** `YYYY-MM-DD`. */
  readonly due: string;
  readonly amountMinor: number;
}

export interface PayInput {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly accountId: string;
  /** Solo con "Me cobraron menos" (D6): > 0 y menor que la suma de las cuotas. */
  readonly chargedMinor?: number;
}

// ---------------------------------------------------------------------------------------------------
// Forma guardada

function readDate(record: Record<string, unknown>, entity: string, field: string): LocalDate {
  const text = readString(record, entity, field);
  if (!isLocalDate(text)) throw new InvalidEntityError(entity, field);
  return text;
}

function parsePayment(value: unknown): InstallmentPayment {
  const entity = 'credit.installments.payment';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const kind = readOneOf(value, entity, 'kind', ['transaction', 'none'] as const);
  const date = readDate(value, entity, 'date');
  if (kind === 'none') {
    if (Object.hasOwn(value, 'transactionId')) throw new InvalidEntityError(entity, 'transactionId');
    return { ...value, kind, date };
  }
  const transactionId = readString(value, entity, 'transactionId');
  if (transactionId === '') throw new InvalidEntityError(entity, 'transactionId');
  if (Object.hasOwn(value, 'linked') && value['linked'] !== true) throw new InvalidEntityError(entity, 'linked');
  return { ...value, kind, date, transactionId };
}

function parseInstallment(value: unknown): CreditInstallment {
  const entity = 'credit.installments';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const raw = value['payment'];
  const base = {
    ...value,
    number: readSafeInt(value, entity, 'number', { min: 1, max: MAX_CREDIT_INSTALLMENTS }),
    due: readDate(value, entity, 'due'),
    amountMinor: readSafeInt(value, entity, 'amountMinor', { min: 1, max: MAX_AMOUNT_MINOR }),
  };
  if (raw === undefined) return base;
  return { ...base, payment: parsePayment(raw) };
}

/**
 * Valida la forma de un registro guardado. Preserva las claves desconocidas (también en cada cuota y en cada pago).
 * No revisa que la categoría o los movimientos existan: eso lo hace `load()`.
 */
export function parseCredit(value: unknown): Credit {
  const entity = 'credit';
  if (!isRecord(value)) throw new InvalidEntityError(entity, 'root');
  const rawInstallments = value['installments'];
  if (!Array.isArray(rawInstallments) || rawInstallments.length < 1 || rawInstallments.length > MAX_CREDIT_INSTALLMENTS) {
    throw new InvalidEntityError(entity, 'installments');
  }
  const installments = rawInstallments.map((item): CreditInstallment => parseInstallment(item));
  installments.forEach((item, index) => {
    const before = installments[index - 1];
    if (item.number !== index + 1) throw new InvalidEntityError(entity, 'installments');
    if (before !== undefined && compareDates(before.due, item.due) >= 0) throw new InvalidEntityError(entity, 'installments');
  });
  if (!sumFits(installments.map((item) => item.amountMinor))) throw new InvalidEntityError(entity, 'installments');
  const provider = readString(value, entity, 'provider');
  if (provider.trim() === '') throw new InvalidEntityError(entity, 'provider');
  const categoryId = readString(value, entity, 'categoryId');
  if (categoryId === '') throw new InvalidEntityError(entity, 'categoryId');
  const result: Credit = {
    ...value,
    id: readString(value, entity, 'id'),
    provider,
    description: readString(value, entity, 'description'),
    categoryId,
    currency: readOneOf(value, entity, 'currency', CURRENCIES),
    purchaseDate: readDate(value, entity, 'purchaseDate'),
    installments,
  };
  if (Object.hasOwn(value, 'cashPriceMinor')) {
    readSafeInt(value, entity, 'cashPriceMinor', { min: 1, max: MAX_AMOUNT_MINOR });
  }
  if (Object.hasOwn(value, 'lastAccountId') && readString(value, entity, 'lastAccountId') === '') {
    throw new InvalidEntityError(entity, 'lastAccountId');
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------
// Reglas

/** Una copia sin la clave `key` (conserva las demás, también las desconocidas). */
function omitKey<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) as Omit<T, K>;
}

/** La suma no pasa de MAX_AMOUNT_MINOR: así ninguna cuenta con créditos se sale de los enteros seguros. */
function sumFits(amounts: readonly number[]): boolean {
  let total = 0;
  for (const amount of amounts) {
    total += amount;
    if (total > MAX_AMOUNT_MINOR) return false;
  }
  return true;
}

function isPositiveAmount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_AMOUNT_MINOR;
}

function checkDate(text: string): LocalDate {
  if (!isLocalDate(text)) throw new ValidationError('invalid-date');
  return parseLocalDate(text);
}

function checkDescription(raw: string): string {
  const description = raw.trim();
  if (codePointLength(description) > MAX_NOTE_CODEPOINTS) throw new ValidationError('note-too-long');
  return description;
}

/** Categoría de gasto que existe; archivada solo si no cambia. */
function checkCategory(categoryId: string, categories: readonly Category[], previous: string | undefined): void {
  const category = categories.find((item) => item.id === categoryId);
  if (category === undefined || category.kind !== 'expense') throw new ValidationError('invalid-credit');
  if (category.archived && categoryId !== previous) throw new ValidationError('archived-category');
}

function checkCashPrice(value: number | undefined | null): void {
  if (value !== undefined && value !== null && !isPositiveAmount(value)) throw new ValidationError('invalid-amount');
}

/** Los vencimientos: el mismo día de cada mes que `firstDue`, ajustado al largo del mes (D3). `null` si sale de rango. */
export function scheduleFrom(firstDue: LocalDate, count: number): LocalDate[] | null {
  const day = parseInt(firstDue.slice(8, 10), 10);
  const first = monthOf(firstDue);
  const dates: LocalDate[] = [];
  for (let index = 0; index < count; index += 1) {
    const month = shiftMonth(first, index);
    const date = month === null ? null : dateIn(month, day);
    if (date === null) return null;
    dates.push(date);
  }
  return dates;
}

function amountsOf(amount: CreditAmountInput, count: number): number[] {
  if (!isPositiveAmount(amount.amountMinor)) throw new ValidationError('invalid-amount');
  if (amount.kind === 'installment') return Array.from({ length: count }, () => amount.amountMinor);
  if (amount.amountMinor < count) throw new ValidationError('invalid-amount');
  return installmentAmounts(amount.amountMinor, count);
}

export function createCredit(id: string, input: CreditInput, categories: readonly Category[], today: LocalDate): Credit {
  const provider = normalizeName(input.provider);
  const description = checkDescription(input.description);
  checkCategory(input.categoryId, categories, undefined);
  if (!isCurrency(input.currency)) throw new ValidationError('invalid-credit');
  const purchaseDate = checkDate(input.purchaseDate);
  const oldest = shiftMonth(monthOf(today), -12 * MAX_PURCHASE_BACK_YEARS);
  if (oldest === null || monthOf(purchaseDate) < oldest) throw new ValidationError('invalid-credit');
  const firstDue = checkDate(input.firstDue);
  if (compareDates(firstDue, purchaseDate) < 0) throw new ValidationError('invalid-credit');
  if (!Number.isSafeInteger(input.count) || input.count < 1 || input.count > MAX_CREDIT_INSTALLMENTS) {
    throw new ValidationError('invalid-installments');
  }
  checkCashPrice(input.cashPriceMinor);
  const amounts = amountsOf(input.amount, input.count);
  if (!sumFits(amounts)) throw new ValidationError('invalid-amount');
  const dues = scheduleFrom(firstDue, input.count);
  if (dues === null) throw new ValidationError('invalid-credit');
  return {
    id,
    provider,
    description,
    categoryId: input.categoryId,
    currency: input.currency,
    purchaseDate,
    ...(input.cashPriceMinor === undefined ? {} : { cashPriceMinor: input.cashPriceMinor }),
    installments: dues.map((due, index) => ({ number: index + 1, due, amountMinor: amounts[index] ?? 0 })),
  };
}

/** Cambia los datos generales. No toca el cronograma ni los gastos ya creados (D3). */
export function editCredit(credit: Credit, input: CreditEditInput, categories: readonly Category[]): Credit {
  const provider = normalizeName(input.provider);
  const description = checkDescription(input.description);
  checkCategory(input.categoryId, categories, credit.categoryId);
  checkCashPrice(input.cashPriceMinor);
  return {
    ...omitKey(credit, 'cashPriceMinor'),
    provider,
    description,
    categoryId: input.categoryId,
    ...(input.cashPriceMinor === null ? {} : { cashPriceMinor: input.cashPriceMinor }),
  };
}

function findInstallment(credit: Credit, number: number): CreditInstallment {
  const item = credit.installments.find((candidate) => candidate.number === number);
  if (item === undefined) throw new ValidationError('not-found');
  return item;
}

function replaceInstallments(credit: Credit, changed: readonly CreditInstallment[]): Credit {
  const byNumber = new Map(changed.map((item) => [item.number, item]));
  return { ...credit, installments: credit.installments.map((item) => byNumber.get(item.number) ?? item) };
}

/** Corrige la fecha y el monto de una cuota sin pagar (D3). La fecha queda entre la de la anterior y la de la siguiente. */
export function editInstallment(credit: Credit, number: number, input: InstallmentEditInput): Credit {
  const item = findInstallment(credit, number);
  if (item.payment !== undefined) throw new ValidationError('installment-paid');
  const due = checkDate(input.due);
  if (!isPositiveAmount(input.amountMinor)) throw new ValidationError('invalid-amount');
  const before = credit.installments.find((candidate) => candidate.number === number - 1);
  const after = credit.installments.find((candidate) => candidate.number === number + 1);
  if (before !== undefined && compareDates(before.due, due) >= 0) throw new ValidationError('invalid-credit');
  if (after !== undefined && compareDates(due, after.due) >= 0) throw new ValidationError('invalid-credit');
  if (before === undefined && compareDates(due, credit.purchaseDate) < 0) throw new ValidationError('invalid-credit');
  const next = replaceInstallments(credit, [{ ...item, due, amountMinor: input.amountMinor }]);
  if (!sumFits(next.installments.map((candidate) => candidate.amountMinor))) throw new ValidationError('invalid-amount');
  return next;
}

/** Las cuotas pedidas, sin pagar y consecutivas (un grupo, D6). */
function unpaidGroup(credit: Credit, numbers: readonly number[]): CreditInstallment[] {
  if (numbers.length === 0) throw new ValidationError('invalid-credit');
  const sorted = [...numbers].sort((a, b) => a - b);
  const items = sorted.map((number) => findInstallment(credit, number));
  items.forEach((item, index) => {
    if (item.payment !== undefined) throw new ValidationError('installment-paid');
    const before = items[index - 1];
    if (before !== undefined && item.number !== before.number + 1) throw new ValidationError('invalid-credit');
  });
  return items;
}

/** La nota del gasto: "Cuota 3 de 12 · Heladera" o "Cuotas 5 a 12 de 12 · Heladera". */
export function installmentNote(credit: Credit, first: number, last: number, categories: readonly Category[]): string {
  const total = credit.installments.length;
  const which = first === last ? `Cuota ${String(first)} de ${String(total)}` : `Cuotas ${String(first)} a ${String(last)} de ${String(total)}`;
  const note = `${which} · ${creditLabel(credit, categories)}`;
  const chars = Array.from(note);
  return chars.length > MAX_NOTE_CODEPOINTS ? chars.slice(0, MAX_NOTE_CODEPOINTS).join('') : note;
}

export interface PaidCredit {
  readonly credit: Credit;
  readonly transaction: Transaction;
}

/**
 * Paga un grupo de cuotas con un gasto nuevo (D4 y D6): de la categoría del crédito, con la cuenta elegida, por la suma de
 * las cuotas o, con "Me cobraron menos", por `chargedMinor` (> 0 y menor que la suma). El gasto lleva `creditId` y el
 * número de la primera cuota. Si la categoría del crédito se archivó después, el gasto igual se crea con ella.
 */
export function payInstallments(
  credit: Credit,
  numbers: readonly number[],
  input: PayInput,
  transactionId: string,
  ctx: TransactionContext,
): PaidCredit {
  const items = unpaidGroup(credit, numbers);
  const sum = items.reduce((total, item) => total + item.amountMinor, 0);
  const charged = input.chargedMinor;
  if (charged !== undefined && (!Number.isSafeInteger(charged) || charged < 1 || charged >= sum)) {
    throw new ValidationError('invalid-amount');
  }
  const first = items[0]?.number ?? 1;
  const last = items[items.length - 1]?.number ?? first;
  const category = ctx.categories.find((item) => item.id === credit.categoryId);
  if (category === undefined || category.kind !== 'expense') throw new ValidationError('invalid-credit');
  const categories = ctx.categories.map((item) => (item.id === category.id ? { ...item, archived: false } : item));
  const created = createTransaction(
    transactionId,
    {
      date: input.date,
      amountMinor: charged ?? sum,
      currency: credit.currency,
      categoryId: credit.categoryId,
      source: { kind: 'account', accountId: input.accountId },
      note: installmentNote(credit, first, last, ctx.categories),
    },
    { ...ctx, categories },
  );
  const transaction: Transaction = { ...created, creditId: credit.id, creditInstallment: first };
  const payment: InstallmentPayment = { kind: 'transaction', date: transaction.date, transactionId };
  const next = replaceInstallments(credit, items.map((item) => ({ ...item, payment })));
  return { credit: { ...next, lastAccountId: input.accountId }, transaction };
}

/**
 * "Ya está cargado" (D5): vincula una cuota sin pagar a un gasto que ya existe. Tiene que ser de gasto, de la moneda del
 * crédito y no estar vinculado a otra cuota. Devuelve el gasto con la marca del crédito.
 */
export function linkInstallment(credit: Credit, number: number, tx: Transaction, categories: readonly Category[]): PaidCredit {
  const [item] = unpaidGroup(credit, [number]);
  if (item === undefined) throw new ValidationError('not-found');
  const kind = categories.find((category) => category.id === tx.categoryId)?.kind;
  if (tx.creditId !== undefined || tx.currency !== credit.currency || kind !== 'expense') {
    throw new ValidationError('invalid-credit');
  }
  const transaction: Transaction = { ...tx, creditId: credit.id, creditInstallment: number };
  const payment: InstallmentPayment = { kind: 'transaction', date: tx.date, transactionId: tx.id, linked: true };
  return { credit: replaceInstallments(credit, [{ ...item, payment }]), transaction };
}

/** "Marcar sin movimiento" (D5). */
export function markInstallmentPaid(credit: Credit, number: number, rawDate: string): Credit {
  const [item] = unpaidGroup(credit, [number]);
  if (item === undefined) throw new ValidationError('not-found');
  return replaceInstallments(credit, [{ ...item, payment: { kind: 'none', date: checkDate(rawDate) } }]);
}

function withoutPayment(item: CreditInstallment): CreditInstallment {
  return omitKey(item, 'payment');
}

export interface UnpaidCredit {
  readonly credit: Credit;
  /** El gasto del pago, si lo había: se borra si la app lo creó, o se le quita la marca si estaba vinculado. */
  readonly transaction: { readonly id: string; readonly linked: boolean } | null;
}

/** "Deshacer el pago" (D6): la cuota y las demás pagadas con el mismo gasto vuelven a sin pagar. */
export function unpayInstallment(credit: Credit, number: number): UnpaidCredit {
  const item = findInstallment(credit, number);
  const payment = item.payment;
  if (payment === undefined) throw new ValidationError('not-found');
  if (payment.kind === 'none') return { credit: replaceInstallments(credit, [withoutPayment(item)]), transaction: null };
  return {
    credit: unpayTransaction(credit, payment.transactionId),
    transaction: { id: payment.transactionId, linked: payment.linked === true },
  };
}

/** Al borrar un gasto (en el Historial o al deshacer), sus cuotas vuelven a sin pagar. Si no tenía ninguna, no cambia. */
export function unpayTransaction(credit: Credit, transactionId: string): Credit {
  const changed = credit.installments.filter(
    (item) => item.payment?.kind === 'transaction' && item.payment.transactionId === transactionId,
  );
  return changed.length === 0 ? credit : replaceInstallments(credit, changed.map(withoutPayment));
}

/** Un crédito con alguna cuota pagada con un gasto no se borra: primero se deshacen los pagos (D6). */
export function assertCanDeleteCredit(credit: Credit): void {
  if (credit.installments.some((item) => item.payment?.kind === 'transaction')) {
    throw new ValidationError('credit-has-payments');
  }
}

/** Para los `assertCanDelete*`: algún crédito usa esta categoría. */
export function creditsUseCategory(credits: readonly Credit[], categoryId: string): boolean {
  return credits.some((credit) => credit.categoryId === categoryId);
}

// ---------------------------------------------------------------------------------------------------
// Cálculos

/** El nombre del crédito: su descripción o, si no tiene, el nombre de la categoría (D1). */
export function creditLabel(credit: Credit, categories: readonly Category[]): string {
  if (credit.description !== '') return credit.description;
  return categories.find((category) => category.id === credit.categoryId)?.name ?? credit.provider;
}

export interface CreditStatus {
  readonly paidCount: number;
  readonly pendingCount: number;
  /** La suma de las cuotas sin pagar. */
  readonly remainingMinor: number;
  readonly totalMinor: number;
  /** La primera cuota sin pagar, o `null` si está terminado. */
  readonly next: CreditInstallment | null;
  /** Cuotas sin pagar con vencimiento ≤ hoy: "¿Se debitó?" (D12). */
  readonly toConfirm: readonly CreditInstallment[];
}

export function creditStatus(credit: Credit, today: LocalDate): CreditStatus {
  let remainingMinor = 0;
  let totalMinor = 0;
  let paidCount = 0;
  const pending: CreditInstallment[] = [];
  for (const item of credit.installments) {
    totalMinor += item.amountMinor;
    if (item.payment === undefined) {
      remainingMinor += item.amountMinor;
      pending.push(item);
    } else {
      paidCount += 1;
    }
  }
  return {
    paidCount,
    pendingCount: pending.length,
    remainingMinor,
    totalMinor,
    next: pending[0] ?? null,
    toConfirm: pending.filter((item) => compareDates(item.due, today) <= 0),
  };
}

export interface FinancialCost {
  /** Total − contado; negativo si el total es menor. */
  readonly costMinor: number;
  /** % sobre el contado, sin redondear; solo para mostrar. */
  readonly percent: number;
}

/** El costo financiero (D7), si se cargó el precio de contado. */
export function financialCost(credit: Credit): FinancialCost | null {
  const cash = credit.cashPriceMinor;
  if (cash === undefined) return null;
  const total = credit.installments.reduce((sum, item) => sum + item.amountMinor, 0);
  const costMinor = total - cash;
  return { costMinor, percent: (costMinor / cash) * 100 };
}

/** El ahorro de un pago con "Me cobraron menos" (D6): la suma de sus cuotas menos lo pagado, o `null` si no hay ahorro. */
export function paidSaving(credit: Credit, transactionId: string, transactions: readonly Transaction[]): number | null {
  const tx = transactions.find((item) => item.id === transactionId);
  if (tx === undefined) return null;
  const sum = credit.installments
    .filter((item) => item.payment?.kind === 'transaction' && item.payment.transactionId === transactionId)
    .reduce((total, item) => total + item.amountMinor, 0);
  const saving = sum - tx.amountMinor;
  return saving > 0 ? saving : null;
}

/**
 * La cuenta que se propone para pagar (D4): la última usada en el crédito, si sigue activa y es de su moneda; si no, la
 * cuenta Mercado Pago de las cuentas por defecto; si no, la primera activa de la moneda en el orden recibido. `null` si
 * no hay ninguna.
 */
export function defaultPaymentAccount(credit: Credit, accounts: readonly Account[]): Account | null {
  const usable = (account: Account | undefined): account is Account =>
    account !== undefined && !account.archived && account.currency === credit.currency;
  const last = accounts.find((account) => account.id === credit.lastAccountId);
  if (usable(last)) return last;
  const mp = accounts.find((account) => account.id === MP_ACCOUNT_ID);
  if (usable(mp)) return mp;
  return accounts.find((account) => usable(account)) ?? null;
}

/**
 * "Ya está cargado" (D5): gastos que podrían ser el pago de una cuota. De la moneda del crédito, de gasto, con el monto
 * de la cuota, a ±3 días del vencimiento y sin vínculo con otra cuota. El más cercano primero.
 */
export function linkCandidates(
  credit: Credit,
  number: number,
  transactions: readonly Transaction[],
  categories: readonly Category[],
): Transaction[] {
  const item = credit.installments.find((candidate) => candidate.number === number);
  if (item === undefined || item.payment !== undefined) return [];
  const expense = new Set(categories.filter((category) => category.kind === 'expense').map((category) => category.id));
  const distance = (tx: Transaction): number => Math.abs(daysBetween(item.due, tx.date));
  return transactions
    .filter(
      (tx) =>
        tx.creditId === undefined &&
        tx.currency === credit.currency &&
        tx.amountMinor === item.amountMinor &&
        expense.has(tx.categoryId) &&
        distance(tx) <= SIMILAR_DAYS,
    )
    .sort((a, b) => distance(a) - distance(b) || (a.id < b.id ? -1 : 1));
}

/** Los montos con los que el proveedor puede mostrar la compra (D9): el precio de contado y el total. */
function purchaseAmounts(credit: Credit): number[] {
  const total = credit.installments.reduce((sum, item) => sum + item.amountMinor, 0);
  return credit.cashPriceMinor === undefined ? [total] : [credit.cashPriceMinor, total];
}

/**
 * D9, en el import: los créditos que podrían ser la compra de una fila del CSV (misma moneda, fecha de compra a ±1 día
 * y el monto como precio de contado o como total).
 */
export function creditsMatchingPurchase(
  credits: readonly Credit[],
  date: LocalDate,
  amountMinor: number,
  currency: Currency,
): Credit[] {
  return credits.filter(
    (credit) =>
      credit.currency === currency &&
      Math.abs(daysBetween(credit.purchaseDate, date)) <= CREDIT_MATCH_DAYS &&
      purchaseAmounts(credit).includes(amountMinor),
  );
}

/**
 * D9, al crear un crédito a mano: gastos ya cargados que podrían ser esta misma compra (sin marca de crédito, de la
 * moneda, a ±1 día de la compra y con el total o el precio de contado). Es solo un aviso.
 */
export function expensesLikePurchase(
  purchaseDate: LocalDate,
  amounts: readonly number[],
  currency: Currency,
  transactions: readonly Transaction[],
  categories: readonly Category[],
): Transaction[] {
  const expense = new Set(categories.filter((category) => category.kind === 'expense').map((category) => category.id));
  return transactions.filter(
    (tx) =>
      tx.creditId === undefined &&
      tx.currency === currency &&
      expense.has(tx.categoryId) &&
      amounts.includes(tx.amountMinor) &&
      Math.abs(daysBetween(purchaseDate, tx.date)) <= CREDIT_MATCH_DAYS,
  );
}

// ---------------------------------------------------------------------------------------------------
// Reparación de los enlaces (revisión de F11b)

export interface CreditLinksRepair {
  readonly credits: readonly Credit[];
  readonly transactions: readonly Transaction[];
  readonly importRows: readonly ImportRow[];
  /** Lo que cambió, para guardarlo en una sola escritura. Vacío si todo estaba bien. */
  readonly changedCredits: readonly Credit[];
  readonly changedTransactions: readonly Transaction[];
  readonly removedImportRowIds: readonly string[];
}

/**
 * Repara los enlaces a medias entre créditos, gastos y marcas del import (por ejemplo, dos ventanas que escribieron
 * con un estado viejo). Nunca borra un gasto:
 * 1. Una cuota pagada con un gasto que no existe, o que es de otro crédito, vuelve a sin pagar.
 * 2. Un gasto que paga una cuota pero no lleva la marca (sin `creditId`) la recupera.
 * 3. Un gasto con `creditId` que ninguna cuota de ese crédito tiene se vuelve a vincular a su cuota, si existe y está
 *    sin pagar (como "Ya está cargado": deshacerlo no lo borra). Si no se puede, pierde la marca y queda como gasto.
 * 4. Una marca \`credit\` del import que apunta a un crédito que no existe se borra: la fila vuelve a pendientes.
 */
/**
 * Un gasto de "Pagar varias" (D6) paga cuotas seguidas desde la suya. Desde `first` se juntan cuotas seguidas sin
 * pagar mientras la suma no pase el monto del gasto: si da exacto, se vinculan todas; si no, solo la primera. La nota
 * del gasto no se mira: el usuario la puede editar.
 */
function relinkGroup(credit: Credit, first: CreditInstallment, amountMinor: number): CreditInstallment[] {
  const group: CreditInstallment[] = [];
  let sum = 0;
  for (const item of credit.installments) {
    if (item.number < first.number) continue;
    if (item.payment !== undefined || item.number !== first.number + group.length) break;
    if (sum + item.amountMinor > amountMinor) break;
    group.push(item);
    sum += item.amountMinor;
    if (sum === amountMinor) return group;
  }
  return [first];
}

export function repairCreditLinks(
  credits: readonly Credit[],
  transactions: readonly Transaction[],
  importRows: readonly ImportRow[],
): CreditLinksRepair {
  const txById = new Map(transactions.map((tx) => [tx.id, tx]));
  const changedTx = new Map<string, Transaction>();
  const currentTx = (id: string): Transaction | undefined => changedTx.get(id) ?? txById.get(id);

  // 1 y 2: desde las cuotas.
  const afterPayments = credits.map((credit) => {
    let next = credit;
    for (const item of credit.installments) {
      if (item.payment?.kind !== 'transaction') continue;
      const tx = currentTx(item.payment.transactionId);
      if (tx === undefined || (tx.creditId !== undefined && tx.creditId !== credit.id)) {
        next = replaceInstallments(next, [withoutPayment(item)]);
      } else if (tx.creditId === undefined) {
        changedTx.set(tx.id, { ...tx, creditId: credit.id, creditInstallment: item.number });
      }
    }
    return next;
  });

  // 3: desde los gastos.
  const creditById = new Map(afterPayments.map((credit) => [credit.id, credit]));
  for (const original of transactions) {
    const tx = currentTx(original.id) ?? original;
    if (tx.creditId === undefined) continue;
    const credit = creditById.get(tx.creditId);
    const pays = credit?.installments.some(
      (item) => item.payment?.kind === 'transaction' && item.payment.transactionId === tx.id,
    );
    if (pays === true) continue;
    const item = credit?.installments.find((candidate) => candidate.number === tx.creditInstallment);
    if (credit !== undefined && item !== undefined && item.payment === undefined) {
      const payment: InstallmentPayment = { kind: 'transaction', date: tx.date, transactionId: tx.id, linked: true };
      creditById.set(credit.id, replaceInstallments(credit, relinkGroup(credit, item, tx.amountMinor).map((one) => ({ ...one, payment }))));
      continue;
    }
    changedTx.set(tx.id, omitKey(omitKey(tx, 'creditId'), 'creditInstallment'));
  }

  const repaired = credits.map((credit) => creditById.get(credit.id) ?? credit);
  const changedCredits = repaired.filter((credit, index) => credit !== credits[index]);
  // 4: marcas que apuntan a un crédito que no existe.
  const removedImportRowIds = importRows
    .filter((mark) => mark.decision === 'credit' && (mark.creditId === undefined || !creditById.has(mark.creditId)))
    .map((mark) => mark.id);
  const removed = new Set(removedImportRowIds);
  return {
    credits: repaired,
    transactions: transactions.map((tx) => changedTx.get(tx.id) ?? tx),
    importRows: importRows.filter((mark) => !removed.has(mark.id)),
    changedCredits,
    changedTransactions: [...changedTx.values()],
    removedImportRowIds,
  };
}
