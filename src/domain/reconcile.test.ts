import { describe, expect, it } from 'vitest';
import { classifyRows, isConsumerCredit, linkedTransactionIds, matchCandidates, parseLocalDate, parseMpReport } from './index';
import type { Category, ImportRow, MpRow, Transaction, TransactionSource } from './index';
import { SAMPLE_REPORT, mpReportText, mpReportTextV2 } from './mp-report.fixture';

const SUPER: Category = { id: 'c-super', name: 'Supermercado', icon: '🛒', kind: 'expense', archived: false };
const SUELDO: Category = { id: 'c-sueldo', name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
const CATEGORIES = [SUPER, SUELDO];

function tx(
  id: string,
  date: string,
  amountMinor: number,
  options: { categoryId?: string; source?: TransactionSource; currency?: 'ARS' | 'USD' } = {},
): Transaction {
  return {
    id,
    date: parseLocalDate(date),
    amountMinor,
    currency: options.currency ?? 'ARS',
    categoryId: options.categoryId ?? SUPER.id,
    note: '',
    source: options.source ?? { kind: 'account', accountId: 'a-mp' },
  };
}

function rowOf(text: string): MpRow {
  const row = parseMpReport(text).rows[0];
  if (row === undefined) throw new Error('sin filas');
  return row;
}

const OUT_1500 = rowOf(mpReportText([{ id: '900000000020', amount: '-1500.00', at: '2026-12-10T10:00:00.000-04:00' }]));

describe('classifyRows', () => {
  const report = parseMpReport(SAMPLE_REPORT);

  it('reparte el ejemplo: par anulado, rendimientos agrupados y el resto pendiente, de lo más nuevo a lo más viejo', () => {
    const result = classifyRows(report, []);
    expect(result.cancelledPairs).toHaveLength(1);
    expect(result.cancelledPairs[0]?.map((row) => row.type)).toStrictEqual(['SETTLEMENT', 'REFUND']);
    expect(result.yields.map((row) => row.sourceId)).toStrictEqual(['910000000001', '910000000002']);
    expect(result.pending.map((p) => p.row.sourceId)).toStrictEqual(['900000000001', '900000000002', '900000000004']);
    expect(result.pending.every((p) => p.refundOf === null)).toBe(true);
    expect(result.processed).toHaveLength(0);
  });

  it('un reintegro parcial (otro monto) no forma par: los dos quedan pendientes', () => {
    const text = mpReportText([
      { id: '900000000030', amount: '-7000.00', at: '2026-12-04T09:00:00.000-04:00' },
      { id: '900000000030', type: 'REFUND', amount: '2000.00', at: '2026-12-05T09:00:00.000-04:00' },
    ]);
    const result = classifyRows(parseMpReport(text), []);
    expect(result.cancelledPairs).toHaveLength(0);
    expect(result.pending).toHaveLength(2);
  });

  it('el reintegro de una compra importada en un reporte anterior queda pendiente con refundOf', () => {
    const text = mpReportText([{ id: '900000000031', type: 'REFUND', amount: '7000.00', at: '2026-12-08T09:00:00.000-04:00' }]);
    const mark: ImportRow = {
      id: 'm1',
      provider: 'mercadopago',
      key: '900000000031|SETTLEMENT|2026-11-29T09:00:00.000-04:00|-7000.00',
      decision: 'imported',
      transactionId: 't-compra',
    };
    const result = classifyRows(parseMpReport(text), [mark]);
    expect(result.pending).toHaveLength(1);
    expect(result.pending[0]?.refundOf).toStrictEqual(mark);
  });

  it('rendimientos: solo entradas SETTLEMENT sin medio de pago ni SUB_UNIT; una salida igual no', () => {
    const text = mpReportText([
      { id: '910000000010', method: '', amount: '5.00', at: '2026-12-04T02:00:00.000-04:00' },
      { id: '910000000011', method: '', amount: '-5.00', at: '2026-12-04T03:00:00.000-04:00' },
      { id: '910000000012', method: '', amount: '5.00', at: '2026-12-04T04:00:00.000-04:00', subUnit: 'Wallet' },
    ]);
    const result = classifyRows(parseMpReport(text), []);
    expect(result.yields.map((row) => row.sourceId)).toStrictEqual(['910000000010']);
    expect(result.pending).toHaveLength(2);
  });

  it('lo ya procesado no se muestra; un segundo archivo que pisa al primero muestra solo lo nuevo', () => {
    const first = classifyRows(report, []);
    const marks: ImportRow[] = [
      ...first.pending.map((p, index) => ({ id: `p${String(index)}`, provider: 'mercadopago' as const, key: p.row.key, decision: 'ignored' as const })),
      ...first.yields.map((row, index) => ({ id: `y${String(index)}`, provider: 'mercadopago' as const, key: row.key, decision: 'ignored' as const })),
      ...first.cancelledPairs.flat().map((row, index) => ({ id: `c${String(index)}`, provider: 'mercadopago' as const, key: row.key, decision: 'refunded' as const })),
    ];
    const second = mpReportText([
      { id: '900000000001', amount: '-1500.00', at: '2026-12-06T23:30:00.000-04:00', unit: 'Mercado Pago', subUnit: 'QR' },
      { id: '900000000040', amount: '-800.00', at: '2026-12-11T10:00:00.000-04:00' },
    ]);
    const result = classifyRows(parseMpReport(second), marks);
    expect(result.processed.map((p) => p.row.sourceId)).toStrictEqual(['900000000001']);
    expect(result.pending.map((p) => p.row.sourceId)).toStrictEqual(['900000000040']);
  });
});

describe('matchCandidates', () => {
  const none = new Set<string>();

  it('mismo monto el mismo día, el anterior y el siguiente; a 2 días no', () => {
    const txs = [
      tx('t-mismo', '2026-12-10', 150000),
      tx('t-antes', '2026-12-09', 150000),
      tx('t-despues', '2026-12-11', 150000),
      tx('t-lejos', '2026-12-08', 150000),
    ];
    expect(matchCandidates(OUT_1500, txs, CATEGORIES, none).map((t) => t.id)).toStrictEqual([
      't-mismo',
      't-antes',
      't-despues',
    ]);
  });

  it('descarta tarjeta, USD, otro monto, el tipo de categoría opuesto y lo ya vinculado', () => {
    const txs = [
      tx('t-tarjeta', '2026-12-10', 150000, { source: { kind: 'card', cardId: 'k', installments: 1 } }),
      tx('t-usd', '2026-12-10', 150000, { currency: 'USD' }),
      tx('t-otro-monto', '2026-12-10', 150001),
      tx('t-ingreso', '2026-12-10', 150000, { categoryId: SUELDO.id }),
      tx('t-sin-categoria', '2026-12-10', 150000, { categoryId: 'no-existe' }),
      tx('t-vinculado', '2026-12-10', 150000),
    ];
    expect(matchCandidates(OUT_1500, txs, CATEGORIES, new Set(['t-vinculado']))).toStrictEqual([]);
  });

  it('una entrada busca entre ingresos', () => {
    const entrada = rowOf(mpReportText([{ id: '900000000021', amount: '1500.00', at: '2026-12-10T10:00:00.000-04:00' }]));
    const txs = [tx('t-gasto', '2026-12-10', 150000), tx('t-ingreso', '2026-12-10', 150000, { categoryId: SUELDO.id })];
    expect(matchCandidates(entrada, txs, CATEGORIES, none).map((t) => t.id)).toStrictEqual(['t-ingreso']);
  });

  it('linkedTransactionIds toma solo imported y matched', () => {
    const marks: ImportRow[] = [
      { id: '1', provider: 'mercadopago', key: 'a', decision: 'imported', transactionId: 't1' },
      { id: '2', provider: 'mercadopago', key: 'b', decision: 'matched', transactionId: 't2' },
      { id: '3', provider: 'mercadopago', key: 'c', decision: 'ignored' },
      { id: '4', provider: 'mercadopago', key: 'd', decision: 'refunded' },
    ];
    expect([...linkedTransactionIds(marks)].sort()).toStrictEqual(['t1', 't2']);
  });
});

describe('isConsumerCredit (D9 de docs/PLAN-F11.md)', () => {
  const at = '2026-12-10T10:00:00.000-04:00';
  const rows = parseMpReport(
    mpReportTextV2([
      { id: '920000000001', method: 'digital_currency', detail: 'consumer_credits', amount: '3000.00', at },
      { id: '920000000002', method: 'digital_currency', detail: 'consumer_credits', amount: '-3000.00', at },
      { id: '920000000003', method: 'digital_currency', detail: 'consumer_credits', type: 'REFUND', amount: '3000.00', at },
      { id: '920000000004', method: 'digital_currency', amount: '3000.00', at },
    ]),
  ).rows;

  it('solo una entrada SETTLEMENT con consumer_credits es una compra con crédito', () => {
    expect(rows.map((row) => isConsumerCredit(row))).toStrictEqual([true, false, false, false]);
  });

  it('el formato viejo no tiene PAYMENT_METHOD: nunca la reconoce', () => {
    const [old] = parseMpReport(mpReportText([{ id: '920000000005', method: 'digital_currency', amount: '3000.00', at }])).rows;
    expect(old !== undefined && isConsumerCredit(old)).toBe(false);
  });

  it('queda pendiente: no es un rendimiento ni sugiere ingresos ya cargados desde la pantalla', () => {
    const report = parseMpReport(mpReportTextV2([{ id: '920000000001', method: 'digital_currency', detail: 'consumer_credits', amount: '3000.00', at }]));
    const result = classifyRows(report, []);
    expect(result.yields).toStrictEqual([]);
    expect(result.pending.map((item) => item.row.sourceId)).toStrictEqual(['920000000001']);
  });
});
