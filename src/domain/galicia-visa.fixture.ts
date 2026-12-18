// Resumen INVENTADO con el diseño de la Visa de Galicia (docs/PLAN-R4.md §0 y §8). Ningún dato real:
// nombres, comercios, comprobantes, montos y fechas son de ejemplo. Arma los textos con posición que
// daría pdf.js, para probar el parser sin pdf.js.
import type { PdfTextItem } from './galicia-visa';

/** Ancho de un carácter, en puntos. */
const CW = 4.5;
const HEIGHT = 8;

/** Columnas (borde izquierdo de cada título; los montos se alinean a la derecha). */
export const FIXTURE_COLUMNS = {
  fecha: 30,
  mark: 72,
  reference: 84,
  installment: 300,
  voucher: 336,
  pesos: 420,
  dollars: 500,
} as const;
const PESOS_RIGHT = FIXTURE_COLUMNS.pesos + 'PESOS'.length * CW;
const DOLLARS_RIGHT = FIXTURE_COLUMNS.dollars + 'DÓLARES'.length * CW;

export function item(page: number, x: number, y: number, str: string): PdfTextItem {
  return { page, x, y, width: str.length * CW, height: HEIGHT, str };
}

function rightAligned(page: number, right: number, y: number, str: string): PdfTextItem {
  return item(page, right - str.length * CW, y, str);
}

/** Centavos con signo → `-33.333,33`. */
export function fmt(minor: number): string {
  const negative = minor < 0;
  const abs = Math.abs(minor);
  const units = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${negative ? '-' : ''}${units},${String(abs % 100).padStart(2, '0')}`;
}

/** Una fila: textos a la izquierda (con su `x`) y, opcionalmente, montos en PESOS y en DÓLARES. */
export interface FixtureRow {
  readonly left: readonly (readonly [number, string])[];
  readonly pesos?: string;
  readonly dollars?: string;
}

export interface FixtureConsumo {
  readonly date: string;
  readonly mark?: string;
  readonly reference: string;
  readonly installment?: string;
  readonly voucher?: string;
  /** Centavos con signo. */
  readonly ars?: number;
  readonly usd?: number;
  /** La marca y la referencia en un solo texto, como a veces las junta pdf.js. */
  readonly mergeMark?: boolean;
}

export function consumoRow(consumo: FixtureConsumo): FixtureRow {
  const left: [number, string][] = [[FIXTURE_COLUMNS.fecha, consumo.date]];
  const mark = consumo.mark ?? '';
  if (consumo.mergeMark === true && mark !== '') {
    left.push([FIXTURE_COLUMNS.mark, `${mark}   ${consumo.reference}`]);
  } else {
    if (mark !== '') left.push([FIXTURE_COLUMNS.mark, mark]);
    left.push([FIXTURE_COLUMNS.reference, consumo.reference]);
  }
  if (consumo.installment !== undefined) left.push([FIXTURE_COLUMNS.installment, consumo.installment]);
  if (consumo.voucher !== undefined) left.push([FIXTURE_COLUMNS.voucher, consumo.voucher]);
  return {
    left,
    ...(consumo.ars === undefined ? {} : { pesos: fmt(consumo.ars) }),
    ...(consumo.usd === undefined ? {} : { dollars: fmt(consumo.usd) }),
  };
}

export const HEADER_ROW: FixtureRow = {
  left: [
    [FIXTURE_COLUMNS.fecha, 'FECHA'],
    [FIXTURE_COLUMNS.reference, 'REFERENCIA'],
    [FIXTURE_COLUMNS.installment, 'CUOTA'],
    [FIXTURE_COLUMNS.voucher, 'COMPROBANTE'],
    [FIXTURE_COLUMNS.pesos, 'PESOS'],
    [FIXTURE_COLUMNS.dollars, 'DÓLARES'],
  ],
};

export interface FixtureSpec {
  readonly dates?: readonly string[];
  readonly labels?: readonly string[];
  readonly consolidated?: readonly FixtureRow[];
  readonly consumos: readonly FixtureConsumo[];
  /** Cuántos consumos van en la página 1; el resto, en la 2 (con su encabezado). */
  readonly pageBreakAfter?: number;
  readonly cardLast4?: string;
  /** Si no se dice, la suma de los consumos. */
  readonly cardTotal?: { readonly ars: number; readonly usd: number };
  readonly charges?: readonly FixtureRow[];
  /** Si no se dice, la suma de todo. */
  readonly total?: { readonly ars: number; readonly usd: number };
  /** La página 2 sin el encabezado de la tabla. */
  readonly page2WithoutHeader?: boolean;
  /** El "PAGO MINIMO" de la cabecera (R4b). Por defecto, en pesos; `null`, sin el bloque. */
  readonly minimum?: { readonly ars?: string; readonly usd?: string } | null;
  /** Filas sueltas que se agregan antes del total de la tarjeta (para probar rechazos). */
  readonly extraBeforeTotal?: readonly FixtureRow[];
}

export const DEFAULT_DATES = ['29-Oct-26', '10-Nov-26', '27-Nov-26', '09-Dic-26', '23-Dic-26', '05-Ene-27'];
export const DEFAULT_LABELS = [
  'Cierre anterior',
  'Vencimiento anterior',
  'Cierre actual',
  'Vencimiento actual',
  'Próximo cierre',
  'Próximo vencimiento',
];

/** El CONSOLIDADO de ejemplo: saldo anterior, pago y la transferencia de la deuda en dólares. */
export const DEFAULT_CONSOLIDATED: readonly FixtureRow[] = [
  { left: [[FIXTURE_COLUMNS.reference, 'SALDO ANTERIOR']], pesos: '150.000,00', dollars: '20,00' },
  { left: [[FIXTURE_COLUMNS.fecha, '10-11-26'], [FIXTURE_COLUMNS.reference, 'SU PAGO EN PESOS']], pesos: '-150.000,00' },
  {
    left: [
      [FIXTURE_COLUMNS.fecha, '10-11-26'],
      [FIXTURE_COLUMNS.reference, 'TRANSFERENCIA DEUDA 20,00 TC1570,000'],
    ],
    pesos: '31.400,00',
    dollars: '-20,00',
  },
];

/** Los cargos de ejemplo, con la base de cálculo en el medio, como en el resumen. */
export const DEFAULT_CHARGES: readonly FixtureRow[] = [
  { left: [[FIXTURE_COLUMNS.reference, 'INTERESES FINANCIACION']], pesos: '1.111,11' },
  { left: [[FIXTURE_COLUMNS.reference, 'DB IVA $ 21%'], [FIXTURE_COLUMNS.installment - 30, '1.111,11']], pesos: '233,33' },
  { left: [[FIXTURE_COLUMNS.reference, 'DB.RG 5617 30% ( 30000,00 )']], pesos: '9.000,00' },
];

export const DEFAULT_CONSUMOS: readonly FixtureConsumo[] = [
  { date: '06-09-26', mark: '*', reference: 'TIENDA EJEMPLO', installment: '03/03', voucher: '004321', ars: 12_000_00 },
  { date: '03-11-26', mark: '*', reference: 'SUPERMERCADO EJEMPLO', voucher: '012345', ars: 33_333_33 },
  { date: '05-11-26', mark: 'K', reference: 'ANTHROPIC* CLAUD in1UXlkqBUSD 20,00', voucher: '000111', usd: 20_00, mergeMark: true },
  { date: '12-11-26', mark: '*', reference: 'FARMACIA INVENTADA', installment: '01/06', voucher: '778899', ars: 5_000_00 },
  { date: '20-11-26', mark: '*', reference: 'CAFE DE PRUEBA', voucher: '000222', ars: 2_500_00 },
  { date: '20-11-26', mark: '*', reference: 'CAFE DE PRUEBA', voucher: '000222', ars: 2_500_00 },
];

function rowAmounts(row: FixtureRow): { ars: number; usd: number } {
  const parse = (text: string | undefined): number => {
    if (text === undefined) return 0;
    const negative = text.startsWith('-');
    const digits = text.replace(/[-.]/g, '').replace(',', '');
    const value = parseInt(digits, 10);
    return negative ? -value : value;
  };
  return { ars: parse(row.pesos), usd: parse(row.dollars) };
}

/** Los textos con posición de un resumen de dos páginas, con todas las sumas correctas salvo que se pida otra cosa. */
export function statementItems(spec: FixtureSpec): PdfTextItem[] {
  const items: PdfTextItem[] = [];
  const consolidated = spec.consolidated ?? DEFAULT_CONSOLIDATED;
  const charges = spec.charges ?? DEFAULT_CHARGES;
  const consumoRows = spec.consumos.map(consumoRow);
  const cardTotal =
    spec.cardTotal ??
    consumoRows.reduce(
      (sum, row) => {
        const amounts = rowAmounts(row);
        return { ars: sum.ars + amounts.ars, usd: sum.usd + amounts.usd };
      },
      { ars: 0, usd: 0 },
    );
  const sumOf = (rows: readonly FixtureRow[]): { ars: number; usd: number } =>
    rows.reduce(
      (sum, row) => {
        const amounts = rowAmounts(row);
        return { ars: sum.ars + amounts.ars, usd: sum.usd + amounts.usd };
      },
      { ars: 0, usd: 0 },
    );
  const consolidatedSum = sumOf(consolidated);
  const chargesSum = sumOf(charges);
  const extraSum = sumOf(spec.extraBeforeTotal ?? []);
  const total = spec.total ?? {
    ars: consolidatedSum.ars + cardTotal.ars + chargesSum.ars + extraSum.ars,
    usd: consolidatedSum.usd + cardTotal.usd + chargesSum.usd + extraSum.usd,
  };

  const put = (page: number, y: number, row: FixtureRow): void => {
    for (const [x, str] of row.left) items.push(item(page, x, y, str));
    // pdf.js agrega textos de un espacio entre columnas: el parser los descarta.
    items.push(item(page, 280, y, ' '));
    if (row.pesos !== undefined) items.push(rightAligned(page, PESOS_RIGHT, y, row.pesos));
    if (row.dollars !== undefined) items.push(rightAligned(page, DOLLARS_RIGHT, y, row.dollars));
  };

  // Página 1: la cabecera, con datos personales inventados que el parser no lee.
  items.push(item(1, 30, 810, 'BANCO DE EJEMPLO - RESUMEN VISA'));
  items.push(item(1, 30, 798, 'TITULAR DE PRUEBA'), item(1, 300, 798, 'CALLE FALSA 123'));
  const dates = spec.dates ?? DEFAULT_DATES;
  const labels = spec.labels ?? DEFAULT_LABELS;
  dates.forEach((date, index) => items.push(item(1, 30 + index * 90, 780, date)));
  labels.forEach((label, index) => items.push(item(1, 22 + index * 90, 769, label)));
  items.push(item(1, 30, 755, 'Saldo actual $ 999.999,99'));
  // "PAGO MINIMO", con "En pesos" (y "En dólares") debajo y el monto debajo de cada uno, como en el resumen.
  const minimum = spec.minimum === undefined ? { ars: '12.345,00' } : spec.minimum;
  if (minimum !== null) {
    items.push(item(1, 430, 810, 'PAGO MINIMO'));
    if (minimum.ars !== undefined) {
      items.push(item(1, 440, 800, 'En pesos'), item(1, 440, 790, `$ ${minimum.ars}`));
    }
    if (minimum.usd !== undefined) {
      items.push(item(1, 510, 800, 'En dólares'), item(1, 510, 790, `U$S ${minimum.usd}`));
    }
  }

  let y = 740;
  const next = (): number => {
    y -= 12;
    return y;
  };
  items.push(item(1, 30, y, 'CONSOLIDADO'));
  put(1, next(), HEADER_ROW);
  for (const row of consolidated) put(1, next(), row);
  items.push(item(1, 30, next(), 'DETALLE DEL CONSUMO'));

  const breakAfter = spec.pageBreakAfter ?? Math.ceil(consumoRows.length / 2);
  consumoRows.slice(0, breakAfter).forEach((row) => {
    put(1, next(), row);
  });

  // Página 2: el detalle sigue, con su encabezado (y un poco de ruido de `y`).
  y = 760;
  items.push(item(2, 30, 790, 'TITULAR DE PRUEBA'));
  if (spec.page2WithoutHeader !== true) put(2, next(), HEADER_ROW);
  consumoRows.slice(breakAfter).forEach((row, index) => {
    put(2, next() + (index % 2 === 0 ? 0.6 : -0.4), row);
  });
  for (const row of spec.extraBeforeTotal ?? []) put(2, next(), row);
  put(2, next(), {
    left: [[FIXTURE_COLUMNS.reference, `TARJETA ${spec.cardLast4 ?? '9999'} Total Consumos de TITULAR DE PRUEBA`]],
    pesos: fmt(cardTotal.ars),
    dollars: fmt(cardTotal.usd),
  });
  for (const row of charges) put(2, next(), row);
  put(2, next(), { left: [[FIXTURE_COLUMNS.reference, 'TOTAL A PAGAR']], pesos: fmt(total.ars), dollars: fmt(total.usd) });

  // "Cuotas a vencer": dos renglones, meses arriba y montos abajo. No se lee.
  items.push(item(2, 30, next(), 'Cuotas a vencer'));
  const monthsY = next();
  const amountsY = next();
  ['Dic/26', 'Ene/27', 'Feb/27'].forEach((month, index) => {
    items.push(item(2, 100 + index * 120, monthsY, month));
    items.push(item(2, 100 + index * 120, amountsY, fmt(5_000_00)));
  });
  return items;
}
