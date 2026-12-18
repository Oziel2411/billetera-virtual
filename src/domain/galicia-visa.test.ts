import { describe, expect, it } from 'vitest';
import { parseShortDate, parseShortMonthDate } from './dates';
import {
  DEFAULT_CHARGES,
  DEFAULT_CONSOLIDATED,
  DEFAULT_CONSUMOS,
  FIXTURE_COLUMNS,
  consumoRow,
  item,
  statementItems,
} from './galicia-visa.fixture';
import type { FixtureSpec } from './galicia-visa.fixture';
import { StatementFormatError, parseGaliciaVisa, parseStatementAmount } from './galicia-visa';
import type { PdfTextItem, StatementFormatReason } from './galicia-visa';

/** El valor, o falla el test si falta. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Falta un dato del fixture.');
  return value;
}

function parse(spec: Partial<FixtureSpec> = {}) {
  return parseGaliciaVisa(statementItems({ consumos: DEFAULT_CONSUMOS, ...spec }));
}

function rejectWith(items: readonly PdfTextItem[], reason: StatementFormatReason): StatementFormatError {
  try {
    parseGaliciaVisa(items);
  } catch (error) {
    expect(error).toBeInstanceOf(StatementFormatError);
    const formatError = error as StatementFormatError;
    expect(formatError.reason).toBe(reason);
    return formatError;
  }
  throw new Error('No rechazó el resumen.');
}

function rejects(spec: Partial<FixtureSpec>, reason: StatementFormatReason): StatementFormatError {
  return rejectWith(statementItems({ consumos: DEFAULT_CONSUMOS, ...spec }), reason);
}

describe('parseShortDate y parseShortMonthDate', () => {
  it('lee dd-mm-aa y dd-Mmm-aa en español', () => {
    expect(parseShortDate('03-11-26')).toBe('2026-11-03');
    expect(parseShortDate('31-12-26')).toBe('2026-12-31');
    expect(parseShortDate('29-02-28')).toBe('2028-02-29');
    expect(parseShortMonthDate('29-Oct-26')).toBe('2026-10-29');
    expect(parseShortMonthDate('04-Dic-26')).toBe('2026-12-04');
    expect(parseShortMonthDate('08-Ene-27')).toBe('2027-01-08');
    expect(parseShortMonthDate('08-ENE-27')).toBe('2027-01-08');
    expect(parseShortMonthDate('15-Set-27')).toBe('2027-09-15');
  });

  it('rechaza fechas imposibles o con otra forma', () => {
    expect(parseShortDate('31-02-26')).toBeNull();
    expect(parseShortDate('29-02-27')).toBeNull();
    expect(parseShortDate('3-11-26')).toBeNull();
    expect(parseShortDate('03/11/26')).toBeNull();
    expect(parseShortMonthDate('04-Dec-26')).toBeNull();
    expect(parseShortMonthDate('31-Abr-26')).toBeNull();
  });
});

describe('parseStatementAmount', () => {
  it('lee punto de miles, coma decimal y el signo adelante', () => {
    expect(parseStatementAmount('33.333,33')).toBe(3_333_333);
    expect(parseStatementAmount('-123.456,78')).toBe(-12_345_678);
    expect(parseStatementAmount('20,00')).toBe(2000);
    expect(parseStatementAmount('1.234.567,89')).toBe(123_456_789);
  });

  it('rechaza otras formas', () => {
    for (const text of ['1.234,5', '1,234.50', '12.34,56', '1234,56', '30000,00', 'TC1570,000', '20', '-', '1.234,56-']) {
      expect(parseStatementAmount(text)).toBeNull();
    }
  });
});

describe('parseGaliciaVisa: un resumen válido', () => {
  it('lee las fechas, los consumos, los cargos, el CONSOLIDADO y los totales', () => {
    const statement = parse();
    expect(statement.dates).toStrictEqual({
      previousClosing: '2026-10-29',
      previousDue: '2026-11-10',
      closing: '2026-11-27',
      due: '2026-12-09',
      nextClosing: '2026-12-23',
      nextDue: '2027-01-05',
    });
    expect(statement.lines.map((line) => [line.date, line.reference, line.currency, line.amountMinor])).toStrictEqual([
      ['2026-09-06', 'TIENDA EJEMPLO', 'ARS', 12_000_00],
      ['2026-11-03', 'SUPERMERCADO EJEMPLO', 'ARS', 33_333_33],
      ['2026-11-05', 'ANTHROPIC* CLAUD in1UXlkqBUSD 20,00', 'USD', 20_00],
      ['2026-11-12', 'FARMACIA INVENTADA', 'ARS', 5_000_00],
      ['2026-11-20', 'CAFE DE PRUEBA', 'ARS', 2_500_00],
      ['2026-11-20', 'CAFE DE PRUEBA', 'ARS', 2_500_00],
    ]);
    const [cuota, , usd, plan] = statement.lines;
    expect(cuota?.installment).toStrictEqual({ number: 3, count: 3 });
    expect(cuota?.voucher).toBe('004321');
    expect(cuota?.mark).toBe('*');
    expect(usd?.mark).toBe('K');
    expect(plan?.installment).toStrictEqual({ number: 1, count: 6 });
    expect(statement.lines.every((line) => line.cardLast4 === '9999' && !line.credit)).toBe(true);

    expect(statement.charges.map((charge) => [charge.chargeKind, charge.label, charge.amountMinor])).toStrictEqual([
      ['interest', 'INTERESES FINANCIACION', 1_111_11],
      ['vat', 'DB IVA $ 21% 1.111,11', 233_33],
      ['perception', 'DB.RG 5617 30% ( 30000,00 )', 9_000_00],
    ]);
    expect(statement.info).toStrictEqual([
      { kind: 'previous-balance', ars: 150_000_00, usd: 20_00, rateMilli: null },
      { kind: 'payment', ars: -150_000_00, usd: 0, rateMilli: null },
      { kind: 'debt-transfer', ars: 31_400_00, usd: -20_00, rateMilli: 1_570_000 },
    ]);
    expect(statement.cards).toStrictEqual([{ last4: '9999', ars: 55_333_33, usd: 20_00 }]);
    expect(statement.total).toStrictEqual({ ars: 31_400_00 + 55_333_33 + 10_344_44, usd: 20_00 });
  });

  it('la marca suelta o pegada a la referencia da lo mismo', () => {
    const merged = parse({ consumos: [{ ...must(DEFAULT_CONSUMOS[1]), mergeMark: true }] });
    const apart = parse({ consumos: [must(DEFAULT_CONSUMOS[1])] });
    expect(merged.lines[0]?.reference).toBe('SUPERMERCADO EJEMPLO');
    expect(merged.lines[0]?.mark).toBe('*');
    expect(merged.lines[0]?.key).toBe(apart.lines[0]?.key);
  });

  it('los textos desordenados dentro de una fila se ordenan por x', () => {
    const items = statementItems({ consumos: DEFAULT_CONSUMOS });
    const shuffled = [...items].reverse();
    expect(parseGaliciaVisa(shuffled)).toStrictEqual(parseGaliciaVisa(items));
  });

  it('un consumo sin comprobante, en dólares y sin marca', () => {
    const statement = parse({ consumos: [{ date: '04-11-26', reference: 'SERVICIO DE EJEMPLO', usd: 5_99 }] });
    expect(statement.lines[0]).toMatchObject({ voucher: '', mark: '', currency: 'USD', amountMinor: 5_99 });
  });

  it('una devolución (monto negativo) es un crédito', () => {
    const statement = parse({
      consumos: [...DEFAULT_CONSUMOS, { date: '21-11-26', reference: 'DEVOLUCION EJEMPLO', voucher: '000333', ars: -2_500_00 }],
    });
    expect(statement.lines.at(-1)).toMatchObject({ credit: true, amountMinor: 2_500_00 });
  });

  it('un cargo desconocido entra con su texto y no rechaza el PDF', () => {
    const statement = parse({
      charges: [...DEFAULT_CHARGES, { left: [[FIXTURE_COLUMNS.reference, 'IMPUESTO DE SELLOS']], pesos: '45,10' }],
    });
    expect(statement.charges.at(-1)).toMatchObject({ chargeKind: 'other', label: 'IMPUESTO DE SELLOS', amountMinor: 45_10 });
  });

  it('un cargo en cero no se importa', () => {
    const statement = parse({
      charges: [{ left: [[FIXTURE_COLUMNS.reference, 'INTERESES FINANCIACION']], pesos: '0,00' }],
    });
    expect(statement.charges).toStrictEqual([]);
  });
});

describe('parseGaliciaVisa: claves', () => {
  it('dos líneas iguales dan …|1 y …|2', () => {
    const keys = parse().lines.map((line) => line.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[4]?.endsWith('|1')).toBe(true);
    expect(keys[5]?.endsWith('|2')).toBe(true);
    expect(keys[4]?.slice(0, -1)).toBe(keys[5]?.slice(0, -1));
  });

  it('las cuotas de una compra comparten la clave de compra, aunque cambie el comprobante (V1 y V2)', () => {
    const first = parse({ consumos: [{ date: '12-11-26', reference: 'FARMACIA INVENTADA', installment: '01/06', voucher: '778899', ars: 5_000_00 }] });
    const second = parse({ consumos: [{ date: '12-11-26', reference: 'FARMACIA INVENTADA', installment: '02/06', voucher: '111111', ars: 5_000_00 }] });
    const a = first.lines[0];
    const b = second.lines[0];
    expect(a?.purchaseKey).toBe(b?.purchaseKey);
    expect(a?.key.startsWith(a.purchaseKey)).toBe(true);
    expect(a?.key).not.toBe(b?.key);
    expect(a?.purchaseKey.endsWith('|6|')).toBe(true);
  });

  it('las claves de los cargos son únicas', () => {
    const statement = parse({ charges: [...DEFAULT_CHARGES, must(DEFAULT_CHARGES[0])] });
    const keys = statement.charges.map((charge) => charge.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('parseGaliciaVisa: falla cerrada', () => {
  it('sin el encabezado de la tabla → not-galicia-visa', () => {
    const items = statementItems({ consumos: DEFAULT_CONSUMOS }).filter((text) => text.str !== 'COMPROBANTE');
    rejectWith(items, 'not-galicia-visa');
  });

  it('un PDF sin texto → no-text', () => {
    rejectWith([], 'no-text');
    rejectWith([item(1, 10, 10, '   ')], 'no-text');
  });

  it('la página 2 sin encabezado → layout-changed, con la página', () => {
    const error = rejects({ page2WithoutHeader: true }, 'layout-changed');
    expect(error.page).toBe(2);
  });

  it('un monto corrido de columna hace fallar la suma', () => {
    const items = statementItems({ consumos: DEFAULT_CONSUMOS }).map((text) =>
      text.str === '33.333,33' ? { ...text, x: text.x + 80 } : text,
    );
    rejectWith(items, 'totals-mismatch');
  });

  it('el Total Consumos que no da → totals-mismatch, con la suma y lo que dice', () => {
    const error = rejects({ cardTotal: { ars: 1_00, usd: 20_00 } }, 'totals-mismatch');
    expect(error.mismatch).toStrictEqual({ currency: 'ARS', sumMinor: 55_333_33, statedMinor: 1_00 });
  });

  it('el TOTAL A PAGAR que no da → total-mismatch', () => {
    const error = rejects({ total: { ars: 1_00, usd: 20_00 } }, 'total-mismatch');
    expect(error.mismatch?.currency).toBe('ARS');
    rejects({ total: { ars: 31_400_00 + 55_333_33 + 10_344_44, usd: 0 } }, 'total-mismatch');
  });

  it('una fila con monto que no se reconoce, antes del total de la tarjeta → unknown-line', () => {
    const error = rejects(
      { extraBeforeTotal: [{ left: [[FIXTURE_COLUMNS.reference, 'ALGO NUEVO']], pesos: '10,00' }] },
      'unknown-line',
    );
    expect(error.page).toBe(2);
    expect(error.row).not.toBeNull();
  });

  it('USD en la referencia con otro monto en DÓLARES → usd-mismatch', () => {
    rejects(
      { consumos: [{ date: '05-11-26', reference: 'SERVICIO in1UXlkqBUSD 20,00', voucher: '000111', usd: 21_00 }] },
      'usd-mismatch',
    );
  });

  it('montos y fechas con otra forma → bad-line o unknown-line', () => {
    const bad = (consumo: Parameters<typeof consumoRow>[0], text: string): void => {
      const items = statementItems({ consumos: [consumo] }).map((t) => (t.str === text ? { ...t, str: text.replace('33.333,33', '33.333,3') } : t));
      expect(() => parseGaliciaVisa(items)).toThrow(StatementFormatError);
    };
    bad({ date: '03-11-26', reference: 'X', voucher: '1', ars: 33_333_33 }, '33.333,33');
    rejects({ consumos: [{ date: '31-02-26', reference: 'FECHA IMPOSIBLE', voucher: '1', ars: 1_00 }] }, 'bad-line');
    rejects({ consumos: [{ date: '03-11-26', reference: 'CUOTA RARA', installment: '07/06', voucher: '1', ars: 1_00 }] }, 'bad-line');
    rejects({ consumos: [{ date: '03-11-26', reference: 'CUOTA CERO', installment: '00/06', voucher: '1', ars: 1_00 }] }, 'bad-line');
    rejects({ consumos: [{ date: '03-11-26', reference: 'DOS MONEDAS', voucher: '1', ars: 1_00, usd: 1_00 }] }, 'bad-line');
  });

  it('faltan las fechas de la cabecera → missing-dates', () => {
    rejects({ labels: ['Cierre anterior', 'Vencimiento anterior', 'Otra cosa', 'Vencimiento actual', 'Próximo cierre', 'Próximo vencimiento'] }, 'missing-dates');
    rejects({ dates: ['29-Oct-26', '10-Nov-26', '27-11-26', '09-Dic-26', '23-Dic-26', '05-Ene-27'] }, 'missing-dates');
  });

  it('sin etiquetas en texto (en el resumen real son dibujo), toma las seis fechas en orden', () => {
    const statement = parseGaliciaVisa(statementItems({ consumos: DEFAULT_CONSUMOS, labels: [] }));
    expect(statement.dates).toStrictEqual({
      previousClosing: '2026-10-29',
      previousDue: '2026-11-10',
      closing: '2026-11-27',
      due: '2026-12-09',
      nextClosing: '2026-12-23',
      nextDue: '2027-01-05',
    });
    // Fuera de orden, no se adivina.
    rejects({ labels: [], dates: ['29-Oct-26', '27-Nov-26', '10-Nov-26', '09-Dic-26', '23-Dic-26', '05-Ene-27'] }, 'missing-dates');
  });

  it('sin ningún Total Consumos → layout-changed', () => {
    const items = statementItems({ consumos: DEFAULT_CONSUMOS }).filter((text) => !text.str.startsWith('TARJETA '));
    expect(() => parseGaliciaVisa(items)).toThrow(StatementFormatError);
  });

  it('los errores nunca incluyen texto del PDF', () => {
    const errors: StatementFormatError[] = [
      rejects({ cardTotal: { ars: 1_00, usd: 20_00 } }, 'totals-mismatch'),
      rejects({ extraBeforeTotal: [{ left: [[FIXTURE_COLUMNS.reference, 'ALGO NUEVO']], pesos: '10,00' }] }, 'unknown-line'),
      rejects({ page2WithoutHeader: true }, 'layout-changed'),
    ];
    for (const error of errors) {
      for (const secret of ['TITULAR', 'CALLE', 'ALGO NUEVO', 'SUPERMERCADO', '33.333']) {
        expect(error.message).not.toContain(secret);
      }
    }
  });
});

describe('parseGaliciaVisa: el CONSOLIDADO', () => {
  it('la transferencia de deuda no es un consumo ni un cargo', () => {
    const statement = parse();
    expect(statement.lines.some((line) => line.reference.includes('TRANSFERENCIA'))).toBe(false);
    expect(statement.charges.some((charge) => charge.label.includes('TRANSFERENCIA'))).toBe(false);
  });

  it('sin transferencia ni pago, también suma', () => {
    const statement = parse({ consolidated: [must(DEFAULT_CONSOLIDATED[0])] });
    expect(statement.info.map((info) => info.kind)).toStrictEqual(['previous-balance']);
  });
});

describe('parseGaliciaVisa: el pago mínimo (R4b)', () => {
  it('lee el pago mínimo en pesos de la cabecera', () => {
    expect(parse().minimumPayment).toStrictEqual({ ars: 12_345_00, usd: null });
  });

  it('lee también el de dólares, si está', () => {
    expect(parse({ minimum: { ars: '12.345,00', usd: '12,34' } }).minimumPayment).toStrictEqual({ ars: 12_345_00, usd: 12_34 });
  });

  it('sin el bloque, o con el título sin monto, es null y no rechaza el PDF', () => {
    expect(parse({ minimum: null }).minimumPayment).toBeNull();
    expect(parse({ minimum: {} }).minimumPayment).toBeNull();
  });

  it('funciona también sin las etiquetas de las fechas', () => {
    expect(parse({ labels: [] }).minimumPayment).toStrictEqual({ ars: 12_345_00, usd: null });
  });
});
