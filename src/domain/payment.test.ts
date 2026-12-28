import { describe, expect, it } from 'vitest';
import {
  InvalidEntityError,
  MAX_AMOUNT_MINOR,
  ValidationError,
  archiveCard,
  createPayment,
  parsePayment,
  arsForUsd,
  usdFromArs,
} from './index';
import type { Card, CardPayment, PaymentInput, ValidationCode } from './index';

function codeOf(fn: () => unknown): ValidationCode | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.code;
    throw error;
  }
  return undefined;
}

const card: Card = { id: 'k1', name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };

const ars: PaymentInput = {
  cardId: 'k1',
  statement: '2026-12',
  date: '2027-01-05',
  debtCurrency: 'ARS',
  appliedMinor: 150_000,
};
const conversion = { paidArsMinor: 12_345_000, rateMinor: 123_450, dollarType: 'mep' } as const;
const usdInPesos: PaymentInput = { ...ars, debtCurrency: 'USD', appliedMinor: 10_000, conversion };

describe('arsForUsd (pago total de dólares en pesos, R5)', () => {
  it('redondea al centavo más cercano', () => {
    expect(arsForUsd(10_000, 123_450)).toBe(12_345_000);
    expect(arsForUsd(1, 150)).toBe(2);
    expect(arsForUsd(1, 149)).toBe(1);
  });

  it('los pesos calculados cancelan exactamente esos dólares, con cualquier cotización de $ 1 o más', () => {
    for (const usd of [1, 7, 1_999, 2_000, 123_457]) {
      for (const rate of [100, 101, 99_999, 145_000, 145_033]) expect(usdFromArs(arsForUsd(usd, rate), rate)).toBe(usd);
    }
  });

  it('rechaza datos inválidos o que desbordan', () => {
    for (const [usd, rate] of [[0, 100], [100, 0], [1.5, 100], [Number.MAX_SAFE_INTEGER, 100]] as const) {
      expect(() => arsForUsd(usd, rate)).toThrow(ValidationError);
    }
  });
});

describe('usdFromArs', () => {
  it('$ 123.450,00 a $ 1.234,50 da US$ 100,00', () => {
    expect(usdFromArs(12_345_000, 123_450)).toBe(10_000);
  });

  it('redondea al más cercano, con la mitad hacia arriba', () => {
    // centavos de USD = ars × 100 / rate
    expect(usdFromArs(5, 1_000)).toBe(1); // 0,5 → 1
    expect(usdFromArs(4, 1_000)).toBe(0); // 0,4 → 0
    expect(usdFromArs(6, 1_000)).toBe(1); // 0,6 → 1
    expect(usdFromArs(1, 300)).toBe(0); // 0,33 → 0
    expect(usdFromArs(2, 300)).toBe(1); // 0,67 → 1
    expect(usdFromArs(25, 1_000)).toBe(3); // 2,5 → 3
    expect(usdFromArs(35, 1_000)).toBe(4); // 3,5 → 4
    expect(usdFromArs(100, 100)).toBe(100); // exacto
  });

  it('con cotizaciones que en float dan 0,49999…, el resultado es exacto', () => {
    // 1,005 no es representable en float: acá se calcula solo con enteros.
    expect(usdFromArs(201, 40_000)).toBe(1); // 0,5025 → 1
    expect(usdFromArs(1_005, 200_000)).toBe(1); // 0,5025 → 1
    expect(usdFromArs(1_000, 200_000)).toBe(1); // 0,5 exacto → 1
    expect(usdFromArs(999, 200_000)).toBe(0); // 0,4995 → 0
  });

  it('el límite de entero seguro da invalid-payment', () => {
    const limit = Math.floor(Number.MAX_SAFE_INTEGER / 200);
    expect(codeOf(() => usdFromArs(limit + 1, 100))).toBe('invalid-payment');
    expect(codeOf(() => usdFromArs(limit, Number.MAX_SAFE_INTEGER))).toBe('invalid-payment');
    expect(() => usdFromArs(limit - 1, 100)).not.toThrow();
  });

  it('datos que no son enteros positivos dan invalid-payment', () => {
    for (const [a, r] of [
      [0, 100],
      [100, 0],
      [-1, 100],
      [100, -5],
      [1.5, 100],
      [100, 1.5],
      [Number.NaN, 100],
      [100, Number.POSITIVE_INFINITY],
    ] as const) {
      expect(codeOf(() => usdFromArs(a, r))).toBe('invalid-payment');
    }
  });
});

describe('parsePayment', () => {
  const stored: CardPayment = { id: 'p1', ...ars, statement: '2026-12' as CardPayment['statement'], date: '2027-01-05' as CardPayment['date'] };

  it('válido, sin conversion', () => {
    expect(parsePayment(stored)).toStrictEqual(stored);
  });

  it('válido, con conversion, y conserva las claves desconocidas (también dentro de conversion)', () => {
    const raw = {
      ...stored,
      debtCurrency: 'USD',
      appliedMinor: 10_000,
      futuro: { a: 1 },
      conversion: { ...conversion, nota: 'x' },
    };
    expect(parsePayment(raw)).toStrictEqual(raw);
  });

  it('conversion incompleta o con valores inválidos', () => {
    const usd = { ...stored, debtCurrency: 'USD' };
    for (const bad of [
      {},
      null,
      'x',
      { rateMinor: 100, dollarType: 'mep' },
      { paidArsMinor: 100, dollarType: 'mep' },
      { paidArsMinor: 100, rateMinor: 100 },
      { paidArsMinor: 0, rateMinor: 100, dollarType: 'mep' },
      { paidArsMinor: 100, rateMinor: 0, dollarType: 'mep' },
      { paidArsMinor: 1.5, rateMinor: 100, dollarType: 'mep' },
      { paidArsMinor: 100, rateMinor: 100, dollarType: 'euro' },
    ]) {
      expect(() => parsePayment({ ...usd, conversion: bad })).toThrow(InvalidEntityError);
    }
  });

  it('conversion con deuda en ARS', () => {
    expect(() => parsePayment({ ...stored, conversion })).toThrow(InvalidEntityError);
  });

  it('montos en 0, fuera de rango o no enteros', () => {
    for (const bad of [0, -1, 1.5, MAX_AMOUNT_MINOR + 1, '5', null]) {
      expect(() => parsePayment({ ...stored, appliedMinor: bad })).toThrow(InvalidEntityError);
    }
  });

  it('forma inválida', () => {
    expect(() => parsePayment(null)).toThrow(InvalidEntityError);
    expect(() => parsePayment({ ...stored, statement: '2026-13' })).toThrow(InvalidEntityError);
    expect(() => parsePayment({ ...stored, date: '2026-02-30' })).toThrow(InvalidEntityError);
    expect(() => parsePayment({ ...stored, debtCurrency: 'EUR' })).toThrow(InvalidEntityError);
    expect(() => parsePayment({ ...stored, cardId: 3 })).toThrow(InvalidEntityError);
  });
});

describe('createPayment', () => {
  it('un pago en ARS, y uno en USD', () => {
    expect(createPayment('p1', ars, [card])).toStrictEqual({ id: 'p1', ...ars });
    const usd: PaymentInput = { ...ars, debtCurrency: 'USD', appliedMinor: 2_500 };
    expect(createPayment('p2', usd, [card])).toStrictEqual({ id: 'p2', ...usd });
  });

  it('un pago en pesos de una deuda en USD conserva la conversión', () => {
    expect(createPayment('p3', usdInPesos, [card])).toStrictEqual({ id: 'p3', ...usdInPesos });
  });

  it('tarjeta inexistente → unknown-card', () => {
    expect(codeOf(() => createPayment('p', { ...ars, cardId: 'otra' }, [card]))).toBe('unknown-card');
  });

  it('una tarjeta archivada se permite', () => {
    expect(codeOf(() => createPayment('p', ars, [archiveCard(card)]))).toBeUndefined();
  });

  it('cada caso de invalid-payment', () => {
    const bad: PaymentInput[] = [
      { ...ars, appliedMinor: 0 },
      { ...ars, appliedMinor: -5 },
      { ...ars, appliedMinor: 1.5 },
      { ...ars, appliedMinor: MAX_AMOUNT_MINOR + 1 },
      { ...ars, appliedMinor: Number.NaN },
      { ...ars, date: '2027-02-30' },
      { ...ars, date: '' },
      { ...ars, statement: '2026-13' },
      { ...ars, statement: 'x' },
      { ...ars, debtCurrency: 'EUR' as never },
      { ...usdInPesos, debtCurrency: 'ARS' }, // conversion con deuda en ARS
      { ...usdInPesos, conversion: { ...conversion, paidArsMinor: 0 } },
      { ...usdInPesos, conversion: { ...conversion, rateMinor: 0 } },
      { ...usdInPesos, conversion: { ...conversion, rateMinor: 1.5 } },
      { ...usdInPesos, conversion: { ...conversion, paidArsMinor: MAX_AMOUNT_MINOR + 1 } },
      { ...usdInPesos, conversion: { ...conversion, dollarType: 'euro' as never } },
    ];
    for (const input of bad) {
      expect(codeOf(() => createPayment('p', input, [card])), JSON.stringify(input)).toBe('invalid-payment');
    }
  });

  it('se puede pagar de más: no se exige que el pago no supere la deuda', () => {
    expect(codeOf(() => createPayment('p', { ...ars, appliedMinor: MAX_AMOUNT_MINOR }, [card]))).toBeUndefined();
  });
});
