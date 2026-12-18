// Resumen en PDF de la Visa de Banco Galicia (docs/PLAN-R4.md §0 y §3). Puro: recibe los textos con
// posición que extrae pdf.js (`src/app/pdf-text.ts`) y no sabe nada del PDF ni del DOM.
import { parseShortDate, parseShortMonthDate } from './dates';
import type { LocalDate } from './dates';
import { MAX_AMOUNT_MINOR } from './money';
import type { Currency } from './money';
import { MAX_INSTALLMENTS } from './transaction';

/** Un texto de una página, como lo da pdf.js: `x` e `y` en puntos desde abajo a la izquierda. */
export interface PdfTextItem {
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly str: string;
}

export const STATEMENT_PROVIDER = 'galicia-visa' as const;

export type StatementFormatReason =
  | 'too-large'
  | 'not-pdf'
  | 'pdf-password'
  | 'no-text'
  | 'not-galicia-visa'
  | 'layout-changed'
  | 'unknown-line'
  | 'bad-line'
  | 'totals-mismatch'
  | 'total-mismatch'
  | 'missing-dates'
  | 'usd-mismatch';

export interface StatementSumMismatch {
  readonly currency: Currency;
  /** Lo que suman las líneas leídas, en centavos. */
  readonly sumMinor: number;
  /** Lo que dice el resumen, en centavos. */
  readonly statedMinor: number;
}

/** El PDF no tiene la forma esperada. Lleva la página y la fila, nunca el texto del PDF. */
export class StatementFormatError extends Error {
  override readonly name = 'StatementFormatError';
  readonly reason: StatementFormatReason;
  readonly page: number | null;
  readonly row: number | null;
  /** Con `totals-mismatch` y `total-mismatch`: cuánto suma y cuánto dice. Lo ve solo el usuario. */
  readonly mismatch: StatementSumMismatch | null;

  constructor(
    reason: StatementFormatReason,
    where: { readonly page: number; readonly row: number } | null = null,
    mismatch: StatementSumMismatch | null = null,
  ) {
    super(
      where === null
        ? `Resumen inválido: ${reason}`
        : `Resumen inválido: ${reason} en la fila ${String(where.row)} de la página ${String(where.page)}`,
    );
    this.reason = reason;
    this.page = where?.page ?? null;
    this.row = where?.row ?? null;
    this.mismatch = mismatch;
  }
}

export interface StatementInstallment {
  /** NN: 1..count. */
  readonly number: number;
  /** MM: 1..72. */
  readonly count: number;
}

/** Una línea del DETALLE DEL CONSUMO. */
export interface StatementLine {
  readonly kind: 'line';
  /** Identifica la línea entre resúmenes (`importRows.key`, §3.4). */
  readonly key: string;
  /** Prefijo de `key` que comparten las cuotas de una misma compra (decisión 6). Termina en `|`. */
  readonly purchaseKey: string;
  readonly page: number;
  readonly row: number;
  readonly date: LocalDate;
  /** `*`, `K` o vacío. Cruda: no se usa. */
  readonly mark: string;
  readonly reference: string;
  readonly installment: StatementInstallment | null;
  /** COMPROBANTE; vacío si no tiene. */
  readonly voucher: string;
  readonly currency: Currency;
  /** Siempre > 0. */
  readonly amountMinor: number;
  /** Monto negativo: una devolución o una bonificación. */
  readonly credit: boolean;
  /** Últimos 4 de la tarjeta (el bloque "TARJETA NNNN Total Consumos"). */
  readonly cardLast4: string;
}

export type StatementChargeKind = 'interest' | 'vat' | 'perception' | 'other';

/** Un cargo después de los totales por tarjeta: intereses, IVA, percepciones u otro. */
export interface StatementCharge {
  readonly kind: 'charge';
  readonly key: string;
  readonly page: number;
  readonly row: number;
  readonly chargeKind: StatementChargeKind;
  /** El texto del banco, sin el monto: va como nota. */
  readonly label: string;
  readonly currency: Currency;
  readonly amountMinor: number;
  readonly credit: boolean;
}

export type StatementInfoKind = 'previous-balance' | 'payment' | 'debt-transfer';

/** Una fila del CONSOLIDADO. No se importa: se muestra (decisión 10). Montos con signo, en centavos. */
export interface StatementInfo {
  readonly kind: StatementInfoKind;
  readonly ars: number;
  readonly usd: number;
  /** Con `debt-transfer`: la cotización, en milésimos de peso por dólar (`TC1450,000` → 1_450_000). */
  readonly rateMilli: number | null;
}

export interface StatementHeaderDates {
  readonly previousClosing: LocalDate | null;
  readonly previousDue: LocalDate | null;
  readonly closing: LocalDate;
  readonly due: LocalDate;
  readonly nextClosing: LocalDate;
  readonly nextDue: LocalDate;
}

export interface StatementCardTotal {
  readonly last4: string;
  readonly ars: number;
  readonly usd: number;
}

/** El pago mínimo de la cabecera (R4b), en centavos. `null` en una moneda que no aparece. */
export interface StatementMinimumPayment {
  readonly ars: number | null;
  readonly usd: number | null;
}

export interface GaliciaStatement {
  readonly dates: StatementHeaderDates;
  /** "PAGO MINIMO" de la cabecera; `null` si no aparece (es opcional: no rechaza el PDF). */
  readonly minimumPayment: StatementMinimumPayment | null;
  /** En el orden del PDF. */
  readonly lines: readonly StatementLine[];
  readonly charges: readonly StatementCharge[];
  readonly info: readonly StatementInfo[];
  readonly cards: readonly StatementCardTotal[];
  /** TOTAL A PAGAR, con signo, en centavos. */
  readonly total: { readonly ars: number; readonly usd: number };
}

// --- Filas y palabras ---------------------------------------------------------------------------

interface Token {
  readonly text: string;
  readonly x: number;
  readonly right: number;
}

interface Row {
  readonly page: number;
  /** Desde 1, de arriba hacia abajo en su página. */
  readonly index: number;
  readonly y: number;
  readonly tokens: readonly Token[];
  /** Mayúsculas, sin tildes, con un espacio entre palabras. */
  readonly text: string;
}

/** Mayúsculas y sin tildes: los títulos se comparan así. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parte un texto de pdf.js en palabras, con la `x` de cada una estimada en proporción a los caracteres. */
function tokensOf(item: PdfTextItem): Token[] {
  const tokens: Token[] = [];
  const length = item.str.length;
  if (length === 0) return tokens;
  const charWidth = item.width / length;
  const re = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(item.str)) !== null) {
    const x = item.x + match.index * charWidth;
    tokens.push({ text: match[0], x, right: x + match[0].length * charWidth });
  }
  return tokens;
}

/** Dos textos van en la misma fila si sus `y` difieren en menos de la mitad del alto (mínimo 2 pt). */
function rowsOf(items: readonly PdfTextItem[]): Row[] {
  const pages = new Map<number, PdfTextItem[]>();
  for (const item of items) {
    if (item.str.trim() === '') continue;
    const list = pages.get(item.page);
    if (list === undefined) pages.set(item.page, [item]);
    else list.push(item);
  }
  const rows: Row[] = [];
  for (const page of [...pages.keys()].sort((a, b) => a - b)) {
    const pageItems = (pages.get(page) ?? []).slice().sort((a, b) => b.y - a.y || a.x - b.x);
    const groups: { y: number; tolerance: number; items: PdfTextItem[] }[] = [];
    for (const item of pageItems) {
      const tolerance = Math.max(2, item.height / 2);
      const last = groups[groups.length - 1];
      if (last !== undefined && Math.abs(last.y - item.y) < Math.max(tolerance, last.tolerance)) {
        last.items.push(item);
      } else {
        groups.push({ y: item.y, tolerance, items: [item] });
      }
    }
    groups.forEach((group, index) => {
      const tokens = group.items.flatMap(tokensOf).sort((a, b) => a.x - b.x);
      rows.push({
        page,
        index: index + 1,
        y: group.y,
        tokens,
        text: normalizeText(tokens.map((token) => token.text).join(' ')),
      });
    });
  }
  return rows;
}

// --- Columnas -----------------------------------------------------------------------------------

interface Columns {
  readonly referenceX: number;
  readonly installmentX: number;
  readonly voucherX: number;
  readonly voucherRight: number;
  readonly pesosRight: number;
  readonly dollarsRight: number;
}

const HEADER_WORDS = ['FECHA', 'REFERENCIA', 'CUOTA', 'COMPROBANTE', 'PESOS', 'DOLARES'] as const;

/** La fila con los seis títulos de la tabla, o `null`. */
function columnsOf(row: Row): Columns | null {
  const found = new Map<string, Token>();
  for (const token of row.tokens) {
    const word = normalizeText(token.text);
    if ((HEADER_WORDS as readonly string[]).includes(word) && !found.has(word)) found.set(word, token);
  }
  const get = (word: (typeof HEADER_WORDS)[number]): Token | undefined => found.get(word);
  const fecha = get('FECHA');
  const reference = get('REFERENCIA');
  const installment = get('CUOTA');
  const voucher = get('COMPROBANTE');
  const pesos = get('PESOS');
  const dollars = get('DOLARES');
  if (
    fecha === undefined ||
    reference === undefined ||
    installment === undefined ||
    voucher === undefined ||
    pesos === undefined ||
    dollars === undefined
  ) {
    return null;
  }
  // El orden de las columnas es fijo: si cambia, el diseño no es el conocido.
  const inOrder = [fecha, reference, installment, voucher, pesos, dollars].every(
    (token, index, all) => index === 0 || (all[index - 1]?.x ?? Infinity) < token.x,
  );
  if (!inOrder) return null;
  return {
    referenceX: reference.x,
    installmentX: installment.x,
    voucherX: voucher.x,
    voucherRight: voucher.right,
    pesosRight: pesos.right,
    dollarsRight: dollars.right,
  };
}

// --- Montos -------------------------------------------------------------------------------------

const AMOUNT_RE = /^(-?)([0-9]{1,3}(?:\.[0-9]{3})*),([0-9]{2})$/;
const SHORT_DATE_TOKEN_RE = /^[0-9]{2}-[0-9]{2}-[0-9]{2}$/;
const INSTALLMENT_RE = /^([0-9]{2})\/([0-9]{2})$/;
const VOUCHER_RE = /^[0-9A-Z]{1,16}$/;
const RATE_RE = /^TC([0-9]{1,6}),([0-9]{3})$/;
const USD_IN_REFERENCE_RE = /USD\s*([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})$/;
const CARD_TOTAL_RE = /\bTARJETA ([0-9]{4}) TOTAL CONSUMOS\b/;

/** Centavos con signo, con aritmética de dígitos (sin `parseFloat`). `null` si no tiene la forma. */
export function parseStatementAmount(text: string): number | null {
  const match = AMOUNT_RE.exec(text);
  if (match === null) return null;
  const units = parseInt((match[2] ?? '').replace(/\./g, ''), 10);
  const minor = units * 100 + parseInt(match[3] ?? '', 10);
  if (!Number.isSafeInteger(minor) || minor > MAX_AMOUNT_MINOR) return null;
  return match[1] === '-' ? -minor : minor;
}

interface RowAmounts {
  readonly ars: number | null;
  readonly usd: number | null;
  /** Las palabras que no son montos de las columnas: la descripción. */
  readonly rest: readonly Token[];
}

/**
 * Los montos de las columnas PESOS y DÓLARES, leídos desde la derecha: cada palabra con forma de
 * monto, a la derecha de COMPROBANTE, va a la columna con el borde derecho más cercano, y como mucho
 * una por columna. La primera que no cumple corta: lo demás es descripción (la base de un impuesto,
 * el `USD 20,00` de una referencia).
 */
function amountsOf(row: Row, columns: Columns): RowAmounts {
  let ars: number | null = null;
  let usd: number | null = null;
  let cut = row.tokens.length;
  for (let index = row.tokens.length - 1; index >= 0; index--) {
    const token = row.tokens[index];
    if (token === undefined) break;
    const value = parseStatementAmount(token.text);
    if (value === null || token.right <= columns.voucherRight) break;
    const toPesos = Math.abs(token.right - columns.pesosRight) <= Math.abs(token.right - columns.dollarsRight);
    if (toPesos ? ars !== null : usd !== null) break;
    if (toPesos) ars = value;
    else usd = value;
    cut = index;
  }
  return { ars, usd, rest: row.tokens.slice(0, cut) };
}

// --- Cabecera -----------------------------------------------------------------------------------

const DATE_LABELS = {
  'CIERRE ANTERIOR': 'previousClosing',
  'VENCIMIENTO ANTERIOR': 'previousDue',
  'CIERRE ACTUAL': 'closing',
  'VENCIMIENTO ACTUAL': 'due',
  'PROXIMO CIERRE': 'nextClosing',
  'PROXIMO VENCIMIENTO': 'nextDue',
} as const;
type DateField = (typeof DATE_LABELS)[keyof typeof DATE_LABELS];

/** Hasta dónde arriba de su etiqueta puede estar una fecha (V8: cada fecha lleva la etiqueta debajo). */
const MAX_LABEL_GAP = 40;

const DATE_ORDER: readonly DateField[] = ['previousClosing', 'previousDue', 'closing', 'due', 'nextClosing', 'nextDue'];
/** Cuánto pueden diferir en altura las fechas de una misma fila. */
const SAME_ROW_GAP = 3;

/** Las seis fechas de una sola fila, de izquierda a derecha y en orden cronológico; si no, nada. */
function datesByPosition(
  dates: readonly { date: LocalDate; page: number; y: number; center: number }[],
): Partial<Record<DateField, LocalDate>> {
  for (const first of dates) {
    const row = dates
      .filter((date) => date.page === first.page && Math.abs(date.y - first.y) <= SAME_ROW_GAP)
      .sort((a, b) => a.center - b.center);
    if (row.length !== DATE_ORDER.length) continue;
    if (row.some((date, index) => index > 0 && date.date <= (row[index - 1]?.date ?? date.date))) continue;
    const found: Partial<Record<DateField, LocalDate>> = {};
    DATE_ORDER.forEach((field, index) => {
      const date = row[index];
      if (date !== undefined) found[field] = date.date;
    });
    return found;
  }
  return {};
}

function headerDates(rows: readonly Row[]): StatementHeaderDates {
  const labels: { field: DateField; page: number; y: number; center: number }[] = [];
  const dates: { date: LocalDate; page: number; y: number; center: number }[] = [];
  for (const row of rows) {
    row.tokens.forEach((token, index) => {
      const date = parseShortMonthDate(token.text);
      if (date !== null) dates.push({ date, page: row.page, y: row.y, center: (token.x + token.right) / 2 });
      const next = row.tokens[index + 1];
      if (next === undefined) return;
      const label = normalizeText(`${token.text} ${next.text}`);
      const field = (DATE_LABELS as Readonly<Record<string, DateField>>)[label];
      if (field !== undefined && !labels.some((item) => item.field === field)) {
        labels.push({ field, page: row.page, y: row.y, center: (token.x + next.right) / 2 });
      }
    });
  }
  const used = new Set<number>();
  const found: Partial<Record<DateField, LocalDate>> = {};
  for (const label of labels) {
    let best: number | null = null;
    let bestDistance = Infinity;
    for (const [index, date] of dates.entries()) {
      const dy = date.y - label.y;
      if (used.has(index) || date.page !== label.page || dy <= 0 || dy > MAX_LABEL_GAP) continue;
      const distance = Math.abs(date.center - label.center);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    }
    const date = best === null ? undefined : dates[best];
    if (best === null || date === undefined) continue;
    used.add(best);
    found[label.field] = date.date;
  }
  // En el resumen real las etiquetas son dibujo, no texto (pdf.js no las extrae). Sin ninguna etiqueta,
  // vale una sola fila con las seis fechas, de izquierda a derecha y en orden: el ciclo de facturación.
  if (labels.length === 0) Object.assign(found, datesByPosition(dates));
  const { closing, due, nextClosing, nextDue } = found;
  if (closing === undefined || due === undefined || nextClosing === undefined || nextDue === undefined) {
    throw new StatementFormatError('missing-dates');
  }
  return {
    previousClosing: found.previousClosing ?? null,
    previousDue: found.previousDue ?? null,
    closing,
    due,
    nextClosing,
    nextDue,
  };
}

// --- Pago mínimo (R4b) ----

/** Hasta dónde debajo de "PAGO MINIMO" se buscan "En pesos" y "En dólares". */
const MINIMUM_LABEL_GAP = 40;
/** Hasta dónde debajo de "En pesos" está el monto. */
const MINIMUM_AMOUNT_GAP = 30;
/** Cuánto puede correrse a la izquierda o a la derecha un texto de su título. */
const MINIMUM_X_SLACK = 40;

interface Placed {
  readonly page: number;
  readonly x: number;
  readonly y: number;
}

/** Dos palabras seguidas de una fila que forman `phrase` (normalizada), con la posición de la primera. */
function findPhrase(rows: readonly Row[], phrase: string, accept: (at: Placed) => boolean): Placed | null {
  for (const row of rows) {
    for (const [index, token] of row.tokens.entries()) {
      const next = row.tokens[index + 1];
      if (next === undefined || normalizeText(`${token.text} ${next.text}`) !== phrase) continue;
      const at = { page: row.page, x: token.x, y: row.y };
      if (accept(at)) return at;
    }
  }
  return null;
}

/** El primer monto debajo de un título, alineado a su izquierda (`$ 12.345,00`, `U$S 12,00`). */
function amountBelow(rows: readonly Row[], label: Placed): number | null {
  for (const row of rows) {
    const dy = label.y - row.y;
    if (row.page !== label.page || dy <= 0 || dy > MINIMUM_AMOUNT_GAP) continue;
    for (const token of row.tokens) {
      if (token.x < label.x - 5 || token.x > label.x + MINIMUM_X_SLACK) continue;
      const value = parseStatementAmount(token.text.replace(/^(?:U\$S|US\$|\$)/, ''));
      if (value !== null && value >= 0) return value;
    }
  }
  return null;
}

/**
 * "PAGO MINIMO", con "En pesos" debajo y el monto debajo de eso; "En dólares", si está, a la misma
 * altura que "En pesos" y a su derecha. Va por posición, como las fechas. Si falta, `null`: es opcional.
 */
function headerMinimum(rows: readonly Row[]): StatementMinimumPayment | null {
  const anchor = findPhrase(rows, 'PAGO MINIMO', () => true);
  if (anchor === null) return null;
  const below = (at: Placed): boolean =>
    at.page === anchor.page && anchor.y - at.y > 0 && anchor.y - at.y <= MINIMUM_LABEL_GAP;
  const pesos = findPhrase(rows, 'EN PESOS', (at) => below(at) && Math.abs(at.x - anchor.x) <= MINIMUM_X_SLACK);
  if (pesos === null) return null;
  const dollars = findPhrase(
    rows,
    'EN DOLARES',
    (at) => below(at) && Math.abs(at.y - pesos.y) <= 3 && at.x > pesos.x && at.x - anchor.x <= 3 * MINIMUM_X_SLACK,
  );
  const ars = amountBelow(rows, pesos);
  const usd = dollars === null ? null : amountBelow(rows, dollars);
  return ars === null && usd === null ? null : { ars, usd };
}

// --- Lectura ------------------------------------------------------------------------------------

function chargeKindOf(text: string): StatementChargeKind {
  if (/\bINTERES/.test(text)) return 'interest';
  if (/\bIVA\b/.test(text)) return 'vat';
  if (/5617/.test(text)) return 'perception';
  return 'other';
}

function joinTokens(tokens: readonly Token[]): string {
  return tokens
    .map((token) => token.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Para las claves: sin `|`, en mayúsculas y sin tildes. */
function keyText(text: string): string {
  return normalizeText(text).replace(/\|/g, '/');
}

function minorText(minor: number): string {
  return String(minor);
}

interface Sums {
  ars: number;
  usd: number;
}

function addTo(sums: Sums, ars: number | null, usd: number | null, where: { page: number; row: number }): void {
  const nextArs = sums.ars + (ars ?? 0);
  const nextUsd = sums.usd + (usd ?? 0);
  if (!Number.isSafeInteger(nextArs) || !Number.isSafeInteger(nextUsd)) throw new StatementFormatError('bad-line', where);
  sums.ars = nextArs;
  sums.usd = nextUsd;
}

function checkSums(sums: Sums, stated: Sums, reason: 'totals-mismatch' | 'total-mismatch', where: { page: number; row: number } | null): void {
  if (sums.ars !== stated.ars) {
    throw new StatementFormatError(reason, where, { currency: 'ARS', sumMinor: sums.ars, statedMinor: stated.ars });
  }
  if (sums.usd !== stated.usd) {
    throw new StatementFormatError(reason, where, { currency: 'USD', sumMinor: sums.usd, statedMinor: stated.usd });
  }
}

type PendingLine = Omit<StatementLine, 'key' | 'purchaseKey' | 'cardLast4'>;

/** Una fila con monto que todavía no se sabe si es un consumo o un cargo. */
interface OpenRow {
  readonly row: Row;
  readonly columns: Columns;
  readonly rest: readonly Token[];
  readonly ars: number | null;
  readonly usd: number | null;
  readonly startsWithDate: boolean;
}

function whereOf(row: Row): { page: number; row: number } {
  return { page: row.page, row: row.index };
}

/** Un cargo en cero (por ejemplo, intereses 0,00) no es nada que importar: `null`. */
function readCharge(open: OpenRow, closing: LocalDate, unique: (base: string) => string): StatementCharge | null {
  const where = whereOf(open.row);
  if (open.ars !== null && open.usd !== null) throw new StatementFormatError('bad-line', where);
  const value = open.ars ?? open.usd ?? 0;
  const currency: Currency = open.ars !== null ? 'ARS' : 'USD';
  if (value === 0) return null;
  const label = joinTokens(open.startsWithDate ? open.rest.slice(1) : open.rest);
  if (label === '') throw new StatementFormatError('bad-line', where);
  const amountMinor = Math.abs(value);
  return {
    kind: 'charge',
    key: unique(`${STATEMENT_PROVIDER}|cargo|${closing}|${keyText(label)}|${currency}|${value < 0 ? '-' : ''}${minorText(amountMinor)}`),
    page: open.row.page,
    row: open.row.index,
    chargeKind: chargeKindOf(normalizeText(label)),
    label,
    currency,
    amountMinor,
    credit: value < 0,
  };
}

/**
 * Lee el resumen entero o lo rechaza entero (falla cerrada, docs/PLAN-R4.md decisión 3): los
 * consumos de cada tarjeta tienen que sumar su "Total Consumos", y todo lo leído desde el
 * CONSOLIDADO tiene que sumar el TOTAL A PAGAR, en pesos y en dólares por separado.
 *
 * Las filas con monto se juntan en un bloque: un "TARJETA NNNN Total Consumos" lo cierra como
 * consumos de esa tarjeta, y el TOTAL A PAGAR, como cargos (lo que viene después del último total).
 */
export function parseGaliciaVisa(items: readonly PdfTextItem[]): GaliciaStatement {
  const rows = rowsOf(items);
  if (rows.length === 0) throw new StatementFormatError('no-text');

  const columnsByPage = new Map<number, Columns>();
  for (const row of rows) {
    if (columnsByPage.has(row.page)) continue;
    const columns = columnsOf(row);
    if (columns !== null) columnsByPage.set(row.page, columns);
  }
  const bodyStart = rows.findIndex(
    (row) => row.text.includes('CONSOLIDADO') || row.text.includes('DETALLE DEL CONSUMO') || columnsOf(row) !== null,
  );
  if (columnsByPage.size === 0 || bodyStart < 0 || !rows.some((row) => row.text.includes('TOTAL A PAGAR'))) {
    throw new StatementFormatError('not-galicia-visa');
  }
  const dates = headerDates(rows.slice(0, bodyStart));
  const minimumPayment = headerMinimum(rows.slice(0, bodyStart));

  const info: StatementInfo[] = [];
  const cards: StatementCardTotal[] = [];
  const lines: StatementLine[] = [];
  const charges: StatementCharge[] = [];
  const all: Sums = { ars: 0, usd: 0 };
  let block: OpenRow[] = [];
  let total: Sums | null = null;
  const seenKeys = new Map<string, number>();
  const unique = (base: string): string => {
    const n = (seenKeys.get(base) ?? 0) + 1;
    seenKeys.set(base, n);
    return `${base}|${String(n)}`;
  };

  for (const row of rows.slice(bodyStart)) {
    const where = whereOf(row);
    const columns = columnsByPage.get(row.page);
    const startsWithDate = SHORT_DATE_TOKEN_RE.test(row.tokens[0]?.text ?? '');
    if (columns === undefined) {
      // Una página con consumos o con el total tiene que tener su encabezado de tabla.
      if (startsWithDate || row.text.includes('TOTAL A PAGAR')) throw new StatementFormatError('layout-changed', where);
      continue;
    }
    const { ars, usd, rest } = amountsOf(row, columns);
    const hasAmount = ars !== null || usd !== null;
    const text = row.text;

    if (text.includes('TOTAL A PAGAR')) {
      if (!hasAmount) throw new StatementFormatError('bad-line', where);
      total = { ars: ars ?? 0, usd: usd ?? 0 };
      break;
    }

    const cardTotal = CARD_TOTAL_RE.exec(text);
    if (cardTotal !== null) {
      if (!hasAmount) throw new StatementFormatError('bad-line', where);
      const last4 = cardTotal[1] ?? '';
      const blockSums: Sums = { ars: 0, usd: 0 };
      const read: PendingLine[] = [];
      for (const open of block) {
        if (!open.startsWithDate) throw new StatementFormatError('unknown-line', whereOf(open.row));
        read.push(readLine(open.row, open.columns, open.rest, open.ars, open.usd, whereOf(open.row)));
        addTo(blockSums, open.ars, open.usd, whereOf(open.row));
      }
      checkSums(blockSums, { ars: ars ?? 0, usd: usd ?? 0 }, 'totals-mismatch', where);
      for (const line of read) {
        const installment = line.installment;
        const purchaseKey = `${STATEMENT_PROVIDER}|${last4}|${line.date}|${keyText(line.reference)}|${String(installment?.count ?? 1)}|`;
        const base = `${purchaseKey}${String(installment?.number ?? 1)}|${line.voucher}|${line.currency}|${line.credit ? '-' : ''}${minorText(line.amountMinor)}`;
        lines.push({ ...line, key: unique(base), purchaseKey, cardLast4: last4 });
      }
      cards.push({ last4, ars: ars ?? 0, usd: usd ?? 0 });
      block = [];
      continue;
    }

    if (!hasAmount) continue;

    if (/\bSALDO ANTERIOR\b/.test(text) || /\bSU PAGO\b/.test(text) || /\bTRANSFERENCIA DEUDA\b/.test(text)) {
      const kind: StatementInfoKind = /\bSALDO ANTERIOR\b/.test(text)
        ? 'previous-balance'
        : /\bSU PAGO\b/.test(text)
          ? 'payment'
          : 'debt-transfer';
      let rateMilli: number | null = null;
      if (kind === 'debt-transfer') {
        for (const token of rest) {
          const rate = RATE_RE.exec(token.text);
          if (rate !== null) rateMilli = parseInt(rate[1] ?? '', 10) * 1000 + parseInt(rate[2] ?? '', 10);
        }
      }
      info.push({ kind, ars: ars ?? 0, usd: usd ?? 0, rateMilli });
      addTo(all, ars, usd, where);
      continue;
    }

    block.push({ row, columns, rest, ars, usd, startsWithDate });
    addTo(all, ars, usd, where);
  }

  if (total === null) throw new StatementFormatError('not-galicia-visa');
  // Sin ningún "Total Consumos", no se sabe a qué tarjeta va cada consumo.
  if (cards.length === 0) throw new StatementFormatError('layout-changed');
  for (const open of block) {
    const charge = readCharge(open, dates.closing, unique);
    if (charge !== null) charges.push(charge);
  }
  checkSums(all, total, 'total-mismatch', null);

  return { dates, minimumPayment, lines, charges, info, cards, total };
}

function readLine(
  row: Row,
  columns: Columns,
  rest: readonly Token[],
  ars: number | null,
  usd: number | null,
  where: { page: number; row: number },
): PendingLine {
  const bad = (): never => {
    throw new StatementFormatError('bad-line', where);
  };
  if ((ars === null) === (usd === null)) return bad();
  const value = ars ?? usd ?? 0;
  if (value === 0) return bad();
  const currency: Currency = ars !== null ? 'ARS' : 'USD';

  const dateToken = rest[0];
  const date = dateToken === undefined ? null : parseShortDate(dateToken.text);
  if (date === null || dateToken === undefined || dateToken.x >= columns.referenceX) return bad();
  let middle = rest.slice(1);

  let mark = '';
  const first = middle[0];
  if (first !== undefined && (first.text === '*' || first.text === 'K') && first.x <= columns.referenceX) {
    mark = first.text;
    middle = middle.slice(1);
  }

  let voucher = '';
  const last = middle[middle.length - 1];
  if (last !== undefined && VOUCHER_RE.test(last.text) && last.x >= (columns.installmentX + columns.voucherX) / 2) {
    voucher = last.text;
    middle = middle.slice(0, -1);
  }

  let installment: StatementInstallment | null = null;
  const maybeInstallment = middle[middle.length - 1];
  const installmentMatch = maybeInstallment === undefined ? null : INSTALLMENT_RE.exec(maybeInstallment.text);
  if (
    maybeInstallment !== undefined &&
    installmentMatch !== null &&
    maybeInstallment.x >= (columns.referenceX + columns.installmentX) / 2
  ) {
    const number = parseInt(installmentMatch[1] ?? '', 10);
    const count = parseInt(installmentMatch[2] ?? '', 10);
    if (number < 1 || count < 1 || number > count || count > MAX_INSTALLMENTS) return bad();
    installment = { number, count };
    middle = middle.slice(0, -1);
  }

  const reference = joinTokens(middle);
  if (reference === '') return bad();

  // Una compra en dólares repite el monto al final de la referencia: tiene que coincidir.
  const usdInReference = USD_IN_REFERENCE_RE.exec(reference);
  if (usdInReference !== null) {
    const inReference = parseStatementAmount(usdInReference[1] ?? '');
    if (currency !== 'USD' || inReference !== Math.abs(value)) {
      throw new StatementFormatError('usd-mismatch', where);
    }
  }

  return {
    kind: 'line',
    page: row.page,
    row: row.index,
    date,
    mark,
    reference,
    installment,
    voucher,
    currency,
    amountMinor: Math.abs(value),
    credit: value < 0,
  };
}
