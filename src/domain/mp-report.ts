// Reporte CSV de dinero en cuenta de Mercado Pago (docs/PLAN-F9.md §0 y §2). Puro: sin DOM ni storage.
import { instantToLocal } from './dates';
import type { LocalDate } from './dates';
import { MAX_AMOUNT_MINOR } from './money';

/** El encabezado exacto, en este orden: un archivo con otro encabezado no se reconoce. */
export const MP_REPORT_HEADER = [
  'SOURCE_ID',
  'PAYMENT_METHOD_TYPE',
  'TRANSACTION_TYPE',
  'TRANSACTION_AMOUNT',
  'TRANSACTION_DATE',
  'FEE_AMOUNT',
  'SETTLEMENT_DATE',
  'REAL_AMOUNT',
  'TAXES_AMOUNT',
  'BUSINESS_UNIT',
  'SUB_UNIT',
  'MONEY_RELEASE_DATE',
] as const;

/** Se chequea con `file.size`, antes de leer el archivo. */
export const MAX_MP_REPORT_BYTES = 5 * 1024 * 1024;

export type ImportFormatReason = 'too-large' | 'not-mp-report' | 'bad-line' | 'duplicate-row';

/** El archivo no tiene la forma esperada. Lleva el número de línea, nunca su contenido. */
export class ImportFormatError extends Error {
  override readonly name = 'ImportFormatError';
  readonly reason: ImportFormatReason;
  /** Línea del archivo (desde 1), o `null` si el problema es el archivo entero. */
  readonly line: number | null;

  constructor(reason: ImportFormatReason, line: number | null = null) {
    super(line === null ? `Reporte inválido: ${reason}` : `Reporte inválido: ${reason} en la línea ${String(line)}`);
    this.reason = reason;
    this.line = line;
  }
}

export type MpDirection = 'out' | 'in';

export interface MpRow {
  /** Línea del archivo (desde 1, el encabezado es la 1). */
  readonly line: number;
  /** `SOURCE_ID|TRANSACTION_TYPE|TRANSACTION_DATE|TRANSACTION_AMOUNT`: identifica la fila entre reportes. */
  readonly key: string;
  readonly sourceId: string;
  /** `TRANSACTION_TYPE` crudo (`SETTLEMENT`, `REFUND` u otro). */
  readonly type: string;
  /** `PAYMENT_METHOD_TYPE` crudo; puede ser vacío. */
  readonly paymentMethod: string;
  /** `SUB_UNIT` crudo; puede ser vacío. */
  readonly subUnit: string;
  /** `out`: salió plata (monto negativo en el archivo). `in`: entró. */
  readonly direction: MpDirection;
  /** Valor absoluto, en centavos. Siempre > 0. */
  readonly amountMinor: number;
  /** Fecha y hora de Buenos Aires, convertidas con el offset del archivo. */
  readonly date: LocalDate;
  readonly time: string;
}

export interface MpReport {
  /** En el orden del archivo. */
  readonly rows: readonly MpRow[];
  /** Filas con monto 0,00: no se importan. */
  readonly zeroRows: number;
}

const SOURCE_ID_RE = /^[0-9]{1,24}$/;
/** Va en la clave (separada por `|`): no puede ser vacío ni tener `|`. Un valor nuevo se acepta. */
const TYPE_RE = /^[^|]{1,40}$/;
/** Las pistas solo se muestran (React escapa el texto): alcanza con un tope de largo. */
const MAX_HINT_LENGTH = 80;
const AMOUNT_RE = /^(-?)([0-9]{1,13})\.([0-9]{2})$/;

/** Columnas por nombre: el encabezado ya se verificó, así que el índice es fijo. */
const COL = Object.fromEntries(MP_REPORT_HEADER.map((name, index) => [name, index])) as Record<
  (typeof MP_REPORT_HEADER)[number],
  number
>;

/** Centavos con aritmética de dígitos (sin `parseFloat`). `null` si el texto no tiene la forma esperada. */
function parseAmount(text: string): { readonly negative: boolean; readonly minor: number } | null {
  const match = AMOUNT_RE.exec(text);
  if (match === null) return null;
  const minor = parseInt(match[2] ?? '', 10) * 100 + parseInt(match[3] ?? '', 10);
  if (!Number.isSafeInteger(minor) || minor > MAX_AMOUNT_MINOR) return null;
  return { negative: match[1] === '-', minor };
}

/**
 * Lee el reporte entero o lo rechaza entero (falla cerrada): encabezado exacto, 12 campos por fila,
 * sin comillas, montos con dos decimales y fechas ISO con offset. Los valores de las pistas
 * (`TRANSACTION_TYPE`, `PAYMENT_METHOD_TYPE`, `SUB_UNIT`) se guardan crudos: uno desconocido no
 * rechaza el archivo, solo queda como pista.
 */
export function parseMpReport(text: string): MpReport {
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const lines = body.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  if (lines[0] !== MP_REPORT_HEADER.join(';')) throw new ImportFormatError('not-mp-report');

  const rows: MpRow[] = [];
  const seen = new Set<string>();
  let zeroRows = 0;
  for (let index = 1; index < lines.length; index++) {
    const lineNumber = index + 1;
    const bad = (): never => {
      throw new ImportFormatError('bad-line', lineNumber);
    };
    const line = lines[index] ?? '';
    if (line.includes('"')) bad();
    const fields = line.split(';');
    if (fields.length !== MP_REPORT_HEADER.length) bad();
    const field = (name: (typeof MP_REPORT_HEADER)[number]): string => fields[COL[name]] ?? '';

    const sourceId = field('SOURCE_ID');
    const type = field('TRANSACTION_TYPE');
    const paymentMethod = field('PAYMENT_METHOD_TYPE');
    const subUnit = field('SUB_UNIT');
    const amountText = field('TRANSACTION_AMOUNT');
    const dateText = field('TRANSACTION_DATE');
    if (
      !SOURCE_ID_RE.test(sourceId) ||
      !TYPE_RE.test(type) ||
      paymentMethod.length > MAX_HINT_LENGTH ||
      subUnit.length > MAX_HINT_LENGTH
    ) {
      bad();
    }
    const amount = parseAmount(amountText);
    const instant = instantToLocal(dateText);
    if (amount === null || instant === null) return bad();

    const key = `${sourceId}|${type}|${dateText}|${amountText}`;
    if (seen.has(key)) throw new ImportFormatError('duplicate-row', lineNumber);
    seen.add(key);

    if (amount.minor === 0) {
      zeroRows++;
      continue;
    }
    rows.push({
      line: lineNumber,
      key,
      sourceId,
      type,
      paymentMethod,
      subUnit,
      direction: amount.negative ? 'out' : 'in',
      amountMinor: amount.minor,
      date: instant.date,
      time: instant.time,
    });
  }
  return { rows, zeroRows };
}
