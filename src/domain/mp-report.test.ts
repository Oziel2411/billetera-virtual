import { describe, expect, it } from 'vitest';
import { ImportFormatError, instantToLocal, parseImportRow, parseMpReport, InvalidEntityError } from './index';
import {
  MP_HEADER_LINE,
  MP_HEADER_LINE_V2,
  SAMPLE_REPORT,
  SAMPLE_ROWS,
  mpLine,
  mpLineV2,
  mpReportText,
  mpReportTextV2,
} from './mp-report.fixture';

function formatError(fn: () => unknown): ImportFormatError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ImportFormatError) return error;
    throw error;
  }
  throw new Error('no lanzó');
}

const GOOD = { id: '900000000010', amount: '-100.00', at: '2026-12-10T10:00:00.000-04:00' };

describe('instantToLocal (offset real, V1)', () => {
  it('23:30 a −04:00 es el día siguiente a las 00:30 en Buenos Aires', () => {
    expect(instantToLocal('2026-12-06T23:30:00.000-04:00')).toStrictEqual({ date: '2026-12-07', time: '00:30' });
  });

  it('22:59 a −04:00 sigue siendo el mismo día, a las 23:59', () => {
    expect(instantToLocal('2026-12-06T22:59:00.000-04:00')).toStrictEqual({ date: '2026-12-06', time: '23:59' });
  });

  it('cruza de mes y de año', () => {
    expect(instantToLocal('2026-11-30T23:45:00.000-04:00')).toStrictEqual({ date: '2026-12-01', time: '00:45' });
    expect(instantToLocal('2026-12-31T23:10:00.000-04:00')).toStrictEqual({ date: '2027-01-01', time: '00:10' });
  });

  it('respeta otros offsets', () => {
    expect(instantToLocal('2026-12-06T03:00:00.000+00:00')).toStrictEqual({ date: '2026-12-06', time: '00:00' });
    expect(instantToLocal('2026-12-06T02:59:00.000+00:00')).toStrictEqual({ date: '2026-12-05', time: '23:59' });
  });

  it('rechaza formas distintas o campos fuera de rango', () => {
    for (const bad of [
      '2026-12-06T23:30:00-04:00',
      '2026-12-06T23:30:00.000Z',
      '2026-12-06 23:30:00.000-04:00',
      '2026-12-06T24:00:00.000-04:00',
      '2026-02-30T10:00:00.000-04:00',
      '2026-12-06T10:00:00.000-15:00',
      '2026-12-06',
      '',
    ]) {
      expect(instantToLocal(bad)).toBeNull();
    }
  });
});

describe('parseMpReport', () => {
  it('lee el reporte de ejemplo: centavos, sentido, fecha y hora de Buenos Aires, pistas crudas', () => {
    const report = parseMpReport(SAMPLE_REPORT);
    expect(report.zeroRows).toBe(1);
    expect(report.rows).toHaveLength(7);
    const [qr, online] = report.rows;
    expect(qr).toMatchObject({
      line: 2,
      sourceId: '900000000001',
      type: 'SETTLEMENT',
      paymentMethod: 'available_money',
      subUnit: 'QR',
      direction: 'out',
      amountMinor: 150000,
      date: '2026-12-07',
      time: '00:30',
      key: '900000000001|SETTLEMENT|2026-12-06T23:30:00.000-04:00|-1500.00',
    });
    expect(online).toMatchObject({ amountMinor: 250050, direction: 'out', subUnit: 'Checkouts', date: '2026-12-05' });
    expect(report.rows.find((row) => row.type === 'REFUND')).toMatchObject({ direction: 'in', amountMinor: 700000 });
  });

  it('acepta BOM, \\r\\n y líneas vacías al final', () => {
    const text = `\uFEFF${mpReportText([GOOD], '\r\n')}\r\n\r\n`;
    expect(parseMpReport(text).rows).toHaveLength(1);
  });

  it('un archivo sin filas da un reporte vacío', () => {
    expect(parseMpReport(`${MP_HEADER_LINE}\n`)).toStrictEqual({ rows: [], zeroRows: 0 });
  });

  it('encabezado distinto, de más, de menos o en otro orden: not-mp-report', () => {
    const header = MP_HEADER_LINE.split(';');
    const variants = [
      '',
      'SOURCE_ID,PAYMENT_METHOD_TYPE',
      [...header, 'EXTRA'].join(';'),
      header.slice(1).join(';'),
      [header[1], header[0], ...header.slice(2)].join(';'),
      header.join(';').toLowerCase(),
    ];
    for (const first of variants) {
      const error = formatError(() => parseMpReport(`${first}\n${mpLine(GOOD)}\n`));
      expect(error.reason).toBe('not-mp-report');
      expect(error.line).toBeNull();
    }
  });

  it('filas mal formadas: bad-line con el número de línea correcto', () => {
    const bad: { readonly line: string; readonly why: string }[] = [
      { line: mpLine({ ...GOOD, amount: '-1234.5' }), why: 'un decimal' },
      { line: mpLine({ ...GOOD, amount: '-1,234.50' }), why: 'coma' },
      { line: mpLine({ ...GOOD, amount: '1e5' }), why: 'exponente' },
      { line: mpLine({ ...GOOD, amount: '.50' }), why: 'sin entero' },
      { line: mpLine({ ...GOOD, amount: '' }), why: 'vacío' },
      { line: mpLine({ ...GOOD, at: '2026-12-10T10:00:00-04:00' }), why: 'fecha sin milisegundos' },
      { line: mpLine({ ...GOOD, at: '2026-12-10' }), why: 'fecha sin hora' },
      { line: mpLine({ ...GOOD, id: '90000A' }), why: 'SOURCE_ID con letras' },
      { line: mpLine({ ...GOOD, subUnit: '"QR"' }), why: 'comillas' },
      { line: `${mpLine(GOOD)};`, why: 'una columna de más' },
      { line: mpLine(GOOD).split(';').slice(0, 11).join(';'), why: 'una columna de menos' },
      { line: '', why: 'línea vacía en el medio' },
    ];
    for (const { line, why } of bad) {
      const text = [MP_HEADER_LINE, mpLine({ ...GOOD, id: '900000000011' }), line, mpLine({ ...GOOD, id: '900000000012' })].join('\n');
      const error = formatError(() => parseMpReport(text));
      expect(error.reason, why).toBe('bad-line');
      expect(error.line, why).toBe(3);
    }
  });

  it('una fila repetida (misma clave) rechaza el archivo', () => {
    const error = formatError(() => parseMpReport(mpReportText([GOOD, { ...GOOD, id: '900000000013' }, GOOD])));
    expect(error.reason).toBe('duplicate-row');
    expect(error.line).toBe(4);
  });

  it('un TRANSACTION_TYPE desconocido no rechaza el archivo: queda crudo', () => {
    const report = parseMpReport(mpReportText([{ ...GOOD, type: 'CHARGEBACK' }]));
    expect(report.rows[0]?.type).toBe('CHARGEBACK');
  });

  it('una pista con caracteres nuevos se acepta cruda; un tipo vacío o con | rechaza la fila', () => {
    const report = parseMpReport(mpReportText([{ ...GOOD, method: 'nuevo-método 2', subUnit: 'Ventas/Otro (beta)*' }]));
    expect(report.rows[0]).toMatchObject({ paymentMethod: 'nuevo-método 2', subUnit: 'Ventas/Otro (beta)*' });
    for (const type of ['', 'A|B']) {
      expect(formatError(() => parseMpReport(mpReportText([{ ...GOOD, type }]))).reason).toBe('bad-line');
    }
    expect(formatError(() => parseMpReport(mpReportText([{ ...GOOD, subUnit: 'x'.repeat(81) }]))).reason).toBe('bad-line');
  });

  it('el mensaje del error nunca trae el contenido de la línea', () => {
    const error = formatError(() => parseMpReport(mpReportText([{ ...GOOD, amount: '-98765.4' }])));
    expect(error.message).not.toContain('98765');
    expect(error.message).not.toContain('900000000010');
  });
});

describe('parseMpReport, formato nuevo (settlement_v2, D17 de docs/PLAN-F11.md)', () => {
  it('el mismo reporte en los dos formatos da las mismas filas y las mismas claves', () => {
    const old = parseMpReport(mpReportText(SAMPLE_ROWS));
    const next = parseMpReport(mpReportTextV2(SAMPLE_ROWS));
    expect(next.zeroRows).toBe(old.zeroRows);
    expect(next.rows).toStrictEqual(old.rows);
    expect(next.rows.map((row) => row.key)).toStrictEqual(old.rows.map((row) => row.key));
  });

  it('PAYMENT_METHOD llega como pista; en el formato viejo es vacío', () => {
    const credit = { id: '920000000001', method: 'digital_currency', amount: '3000.00', at: '2026-12-10T10:00:00.000-04:00' };
    const [next] = parseMpReport(mpReportTextV2([{ ...credit, detail: 'consumer_credits' }])).rows;
    expect(next).toMatchObject({ paymentMethod: 'digital_currency', paymentMethodDetail: 'consumer_credits', direction: 'in' });
    const [old] = parseMpReport(mpReportText([credit])).rows;
    expect(old?.paymentMethodDetail).toBe('');
  });

  it('acepta BOM y \\r\\n como el formato viejo', () => {
    expect(parseMpReport(`\uFEFF${mpReportTextV2([GOOD], '\r\n')}`).rows).toHaveLength(1);
  });

  it('encabezado nuevo con una columna de más, de menos o en otro orden: not-mp-report', () => {
    const header = MP_HEADER_LINE_V2.split(';');
    for (const first of [
      [...header, 'EXTRA'].join(';'),
      header.slice(0, -1).join(';'),
      [header[1], header[0], ...header.slice(2)].join(';'),
      // Las columnas del nuevo en el orden del viejo, o mezcla de los dos.
      [...MP_HEADER_LINE.split(';'), 'PAYMENT_METHOD', 'TRANSACTION_CURRENCY', 'SETTLEMENT_NET_AMOUNT'].join(';'),
    ]) {
      const error = formatError(() => parseMpReport(`${first}\n${mpLineV2(GOOD)}\n`));
      expect(error.reason).toBe('not-mp-report');
    }
  });

  it('una fila con la cantidad de campos del otro formato: bad-line', () => {
    expect(formatError(() => parseMpReport(`${MP_HEADER_LINE_V2}\n${mpLine(GOOD)}\n`))).toMatchObject({ reason: 'bad-line', line: 2 });
    expect(formatError(() => parseMpReport(`${MP_HEADER_LINE}\n${mpLineV2(GOOD)}\n`))).toMatchObject({ reason: 'bad-line', line: 2 });
  });

  it('otra moneda, o vacía, rechaza el archivo entero con su línea, aunque el monto sea 0', () => {
    for (const currency of ['USD', '', 'ars']) {
      const text = mpReportTextV2([GOOD, { ...GOOD, id: '900000000014', currency }]);
      expect(formatError(() => parseMpReport(text)), currency).toMatchObject({ reason: 'unsupported-currency', line: 3 });
    }
    const zero = mpReportTextV2([{ ...GOOD, amount: '0.00', currency: 'USD' }]);
    expect(formatError(() => parseMpReport(zero)).reason).toBe('unsupported-currency');
  });

  it('un PAYMENT_METHOD de más de 80 caracteres: bad-line', () => {
    const text = mpReportTextV2([{ ...GOOD, detail: 'x'.repeat(81) }]);
    expect(formatError(() => parseMpReport(text)).reason).toBe('bad-line');
  });

  it('el mensaje de otra moneda no trae el contenido de la línea', () => {
    const error = formatError(() => parseMpReport(mpReportTextV2([{ ...GOOD, currency: 'USD' }])));
    expect(error.message).not.toContain('USD');
    expect(error.message).not.toContain('900000000010');
  });
});

describe('parseImportRow', () => {
  const base = { id: 'r1', provider: 'mercadopago', key: '9|SETTLEMENT|x|-1.00' };

  it('acepta las cuatro decisiones y conserva claves desconocidas', () => {
    expect(parseImportRow({ ...base, decision: 'imported', transactionId: 't1', extra: 1 })).toStrictEqual({
      ...base,
      decision: 'imported',
      transactionId: 't1',
      extra: 1,
    });
    expect(parseImportRow({ ...base, decision: 'matched', transactionId: 't1' }).transactionId).toBe('t1');
    expect(parseImportRow({ ...base, decision: 'ignored' }).decision).toBe('ignored');
    expect(parseImportRow({ ...base, decision: 'refunded' }).decision).toBe('refunded');
  });

  it('falla cerrada: transactionId obligatorio con imported y matched, prohibido con ignored y refunded', () => {
    for (const bad of [
      { ...base, decision: 'imported' },
      { ...base, decision: 'matched', transactionId: '' },
      { ...base, decision: 'ignored', transactionId: 't1' },
      { ...base, decision: 'refunded', transactionId: 't1' },
      { ...base, decision: 'otra' },
      { ...base, provider: 'banco', decision: 'ignored' },
      { ...base, key: '', decision: 'ignored' },
      null,
      [],
    ]) {
      expect(() => parseImportRow(bad)).toThrow(InvalidEntityError);
    }
  });
});
