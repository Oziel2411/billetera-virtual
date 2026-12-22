// Reporte de Mercado Pago INVENTADO para los tests: misma forma que el real, ningún dato real.
// Los ids empiezan con 9 y los montos son redondos a propósito. Nunca copiar acá un reporte real.
import { MP_REPORT_HEADER, MP_REPORT_HEADER_V2 } from './mp-report';

export const MP_HEADER_LINE = MP_REPORT_HEADER.join(';');
/** El encabezado del formato nuevo (`settlement_v2`, docs/PLAN-F11.md, D17). */
export const MP_HEADER_LINE_V2 = MP_REPORT_HEADER_V2.join(';');

interface FixtureRow {
  readonly id: string;
  readonly method?: string;
  readonly type?: string;
  readonly amount: string;
  readonly at: string;
  readonly unit?: string;
  readonly subUnit?: string;
  /** Solo en el formato nuevo: `PAYMENT_METHOD` (por ejemplo, `consumer_credits`). */
  readonly detail?: string;
  /** Solo en el formato nuevo: `TRANSACTION_CURRENCY`. Por defecto, `ARS`. */
  readonly currency?: string;
}

/** Una línea del reporte, con los campos que no se usan rellenados igual que en el original. */
export function mpLine(row: FixtureRow): string {
  return [
    row.id,
    row.method ?? 'available_money',
    row.type ?? 'SETTLEMENT',
    row.amount,
    row.at,
    '0.00',
    row.at,
    row.amount,
    '0.00',
    row.unit ?? '',
    row.subUnit ?? '',
    row.at,
  ].join(';');
}

export function mpReportText(rows: readonly FixtureRow[], lineEnd = '\n'): string {
  return [MP_HEADER_LINE, ...rows.map(mpLine), ''].join(lineEnd);
}

/** La misma fila en el formato nuevo: 15 columnas en otro orden (D17). */
export function mpLineV2(row: FixtureRow): string {
  return [
    row.at,
    row.at,
    row.at,
    row.id,
    row.method ?? 'available_money',
    row.type ?? 'SETTLEMENT',
    row.amount,
    '0.00',
    row.amount,
    '0.00',
    row.unit ?? '',
    row.subUnit ?? '',
    row.detail ?? '',
    row.currency ?? 'ARS',
    row.amount,
  ].join(';');
}

export function mpReportTextV2(rows: readonly FixtureRow[], lineEnd = '\n'): string {
  return [MP_HEADER_LINE_V2, ...rows.map(mpLineV2), ''].join(lineEnd);
}

/** Un reporte de ejemplo con un caso de cada clase. */
export const SAMPLE_ROWS: readonly FixtureRow[] = [
  // Salida con QR a las 23:30 a −04:00: en Buenos Aires es el día siguiente a las 00:30.
  { id: '900000000001', amount: '-1500.00', at: '2026-12-06T23:30:00.000-04:00', unit: 'Mercado Pago', subUnit: 'QR' },
  // Compra online.
  { id: '900000000002', amount: '-2500.50', at: '2026-12-05T10:00:00.000-04:00', unit: 'Mercado Pago', subUnit: 'Checkouts' },
  // Compra anulada con su reintegro, dentro del mismo archivo.
  { id: '900000000003', amount: '-7000.00', at: '2026-12-04T09:00:00.000-04:00' },
  { id: '900000000003', type: 'REFUND', amount: '7000.00', at: '2026-12-04T09:00:00.000-04:00' },
  // Rendimientos: entradas chicas de madrugada, sin medio de pago ni SUB_UNIT.
  { id: '910000000001', method: '', amount: '12.34', at: '2026-12-05T02:00:00.000-04:00' },
  { id: '910000000002', method: '', amount: '10.00', at: '2026-12-04T02:00:00.000-04:00' },
  // Entrada por transferencia desde un banco.
  { id: '900000000004', method: 'bank_transfer', amount: '30000.00', at: '2026-12-03T12:00:00.000-04:00' },
  // Una fila en cero: no se importa.
  { id: '900000000005', amount: '0.00', at: '2026-12-03T13:00:00.000-04:00' },
];

export const SAMPLE_REPORT = mpReportText(SAMPLE_ROWS);
