import { describe, expect, it } from 'vitest';
import {
  InvalidEntityError,
  ValidationError,
  archiveCard,
  assertCanDeleteCard,
  clearStatementDates,
  closingOf,
  createCard,
  monthOf,
  parseCard,
  parseLocalDate,
  renameCard,
  setCardDays,
  setStatementDates,
  statementFor,
} from './index';
import type { Card, CardPayment, Transaction, ValidationCode, YearMonth } from './index';

const date = parseLocalDate;
function ym(text: string): YearMonth {
  return monthOf(date(`${text}-01`));
}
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

function purchase(id: string, on: string, cardId = 'k1'): Transaction {
  return {
    id,
    date: date(on),
    amountMinor: 100,
    currency: 'ARS',
    categoryId: 'c',
    note: '',
    source: { kind: 'card', cardId, installments: 1 },
  };
}

describe('parseCard', () => {
  it('válido, y preserva claves desconocidas (también en las correcciones)', () => {
    const raw = {
      ...card,
      futuro: 1,
      overrides: [{ period: '2026-12', closing: '2027-01-02', due: '2027-01-12', nota: 'x' }],
    };
    expect(parseCard(raw)).toStrictEqual(raw);
  });

  it('día inválido (0, 32 o no entero)', () => {
    for (const bad of [0, 32, 1.5, '5', null]) {
      expect(() => parseCard({ ...card, closingDay: bad })).toThrow(InvalidEntityError);
      expect(() => parseCard({ ...card, dueDay: bad })).toThrow(InvalidEntityError);
    }
  });

  it('overrides con forma inválida', () => {
    expect(() => parseCard({ ...card, overrides: undefined })).toThrow(InvalidEntityError);
    expect(() => parseCard({ ...card, overrides: {} })).toThrow(InvalidEntityError);
    expect(() => parseCard({ ...card, overrides: [null] })).toThrow(InvalidEntityError);
    expect(() => parseCard({ ...card, overrides: [{ period: '2026-13', closing: '2026-12-01', due: '2026-12-10' }] })).toThrow(InvalidEntityError);
    expect(() => parseCard({ ...card, overrides: [{ period: '2026-12', closing: '2026-02-30', due: '2026-12-10' }] })).toThrow(InvalidEntityError);
    expect(() => parseCard({ ...card, overrides: [{ period: '2026-12', closing: '2026-12-01' }] })).toThrow(InvalidEntityError);
    expect(() => parseCard(null)).toThrow(InvalidEntityError);
  });
});

describe('createCard / renameCard / archiveCard', () => {
  it('normaliza el nombre y valida los días', () => {
    expect(createCard('k1', { name: '  Visa  ', closingDay: 28, dueDay: 8 }, [])).toStrictEqual(card);
    expect(codeOf(() => createCard('k1', { name: ' ', closingDay: 28, dueDay: 8 }, []))).toBe('name-required');
    expect(codeOf(() => createCard('k1', { name: 'x'.repeat(41), closingDay: 28, dueDay: 8 }, []))).toBe('name-too-long');
    expect(codeOf(() => createCard('k1', { name: 'V', closingDay: 0, dueDay: 8 }, []))).toBe('invalid-day');
    expect(codeOf(() => createCard('k1', { name: 'V', closingDay: 28, dueDay: 32 }, []))).toBe('invalid-day');
    expect(codeOf(() => createCard('k1', { name: 'V', closingDay: 2.5, dueDay: 8 }, []))).toBe('invalid-day');
  });

  it('duplicate-name entre tarjetas no archivadas', () => {
    expect(codeOf(() => createCard('k2', { name: 'VISA', closingDay: 1, dueDay: 10 }, [card]))).toBe('duplicate-name');
    expect(codeOf(() => createCard('k2', { name: 'VISA', closingDay: 1, dueDay: 10 }, [archiveCard(card)]))).toBeUndefined();
    const other = createCard('k2', { name: 'Master', closingDay: 1, dueDay: 10 }, [card]);
    expect(codeOf(() => renameCard(other, 'visa', [card, other]))).toBe('duplicate-name');
    expect(renameCard(other, ' Mastercard ', [card, other]).name).toBe('Mastercard');
  });
});

describe('assertCanDeleteCard', () => {
  it('in-use solo con compras de esa tarjeta', () => {
    expect(codeOf(() => { assertCanDeleteCard('k1', [purchase('1', '2026-12-01')], []); })).toBe('in-use');
    expect(() => { assertCanDeleteCard('k1', [purchase('1', '2026-12-01', 'otra')], []); }).not.toThrow();
    expect(() => { assertCanDeleteCard('k1', [], []); }).not.toThrow();
  });
});

describe('setStatementDates', () => {
  const dec = ym('2026-12');

  it('acepta cierre en P o hasta el día 10 del mes siguiente', () => {
    expect(setStatementDates(card, dec, '2026-12-26', '2027-01-06', []).overrides).toHaveLength(1);
    expect(setStatementDates(card, dec, '2027-01-10', '2027-01-20', []).overrides).toHaveLength(1);
  });

  it('fuera de la ventana', () => {
    expect(codeOf(() => setStatementDates(card, dec, '2027-01-11', '2027-01-20', []))).toBe('invalid-statement-dates');
    expect(codeOf(() => setStatementDates(card, dec, '2026-11-30', '2026-12-10', []))).toBe('invalid-statement-dates');
    expect(codeOf(() => setStatementDates(card, dec, '2027-02-02', '2027-02-12', []))).toBe('invalid-statement-dates');
  });

  it('vencimiento antes del cierre, el mismo día o más de 31 días después', () => {
    expect(codeOf(() => setStatementDates(card, dec, '2026-12-26', '2026-12-26', []))).toBe('invalid-statement-dates');
    expect(codeOf(() => setStatementDates(card, dec, '2026-12-26', '2026-12-20', []))).toBe('invalid-statement-dates');
    expect(codeOf(() => setStatementDates(card, dec, '2026-12-26', '2027-01-27', []))).toBe('invalid-statement-dates');
    expect(codeOf(() => setStatementDates(card, dec, '2026-12-26', '2027-01-26', []))).toBeUndefined();
  });

  it('fechas mal formadas', () => {
    expect(codeOf(() => setStatementDates(card, dec, 'x', '2027-01-06', []))).toBe('invalid-date');
    expect(codeOf(() => setStatementDates(card, dec, '2026-12-26', '', []))).toBe('invalid-date');
  });

  it('cierres no crecientes con los vecinos', () => {
    // Noviembre cierra el 28/11 (calculado): diciembre no puede cerrar antes ni ese día.
    expect(codeOf(() => setStatementDates({ ...card, closingDay: 5 }, dec, '2026-12-03', '2026-12-13', []))).toBeUndefined();
    const withDec = setStatementDates(card, dec, '2027-01-05', '2027-01-15', []);
    // Enero (calculado) cierra el 28/1: bien. Pero corregir enero el 4/1 no es posterior al 5/1.
    expect(codeOf(() => setStatementDates(withDec, ym('2027-01'), '2027-01-04', '2027-01-14', []))).toBe('invalid-statement-dates');
    expect(codeOf(() => setStatementDates(withDec, ym('2027-01'), '2027-01-06', '2027-01-16', []))).toBeUndefined();
    // Corregir noviembre el 6/12 pisa el cierre corregido de diciembre.
    expect(codeOf(() => setStatementDates(withDec, ym('2026-11'), '2026-12-06', '2026-12-16', []))).toBeUndefined();
    expect(codeOf(() => setStatementDates(withDec, ym('2026-11'), '2027-01-06', '2027-01-16', []))).toBe('invalid-statement-dates');
  });

  it('reemplaza la corrección del mismo período y mantiene el orden', () => {
    const a = setStatementDates(card, ym('2027-01'), '2027-01-26', '2027-02-05', []);
    const b = setStatementDates(a, ym('2026-12'), '2026-12-26', '2027-01-05', []);
    const c = setStatementDates(b, ym('2026-12'), '2026-12-27', '2027-01-06', []);
    expect(c.overrides.map((o) => o.period)).toStrictEqual(['2026-12', '2027-01']);
    expect(closingOf(c, ym('2026-12'))).toBe('2026-12-27');
  });
});

describe('clearStatementDates', () => {
  it('quita la corrección', () => {
    const fixed = setStatementDates(card, ym('2026-12'), '2026-12-26', '2027-01-06', []);
    expect(clearStatementDates(fixed, ym('2026-12'), []).overrides).toStrictEqual([]);
  });

  it('se rechaza si deja cierres no crecientes y no cambia la tarjeta', () => {
    // Día aproximado 3. Noviembre se corrigió para cerrar el 5/12; quitar la corrección de diciembre
    // la dejaría cerrando el 3/12, antes que noviembre.
    const base: Card = { ...card, closingDay: 3, dueDay: 15 };
    const withDec0 = setStatementDates(base, ym('2026-12'), '2027-01-02', '2027-01-12', []);
    const withDec = setStatementDates(withDec0, ym('2026-11'), '2026-12-05', '2026-12-15', []);
    expect(codeOf(() => clearStatementDates(withDec, ym('2026-12'), []))).toBe('invalid-statement-dates');
    expect(withDec.overrides).toHaveLength(2);
  });
});

describe('setCardDays', () => {
  const today = date('2026-12-15');

  it('fija los períodos cerrados desde antes de la primera compra, salvo los ya corregidos; el abierto toma los días nuevos', () => {
    const txs = [
      purchase('1', '2026-10-20'), // resumen 2026-10 (cerrado)
      purchase('2', '2026-11-10'), // resumen 2026-11 (cerrado)
      purchase('3', '2026-12-10'), // resumen 2026-12 (abierto: cierra el 28/12)
      purchase('4', '2026-09-10', 'otra'), // otra tarjeta: no cuenta
    ];
    const withNov = setStatementDates(card, ym('2026-11'), '2026-11-26', '2026-12-07', []);
    const next = setCardDays(withNov, { closingDay: 5, dueDay: 20 }, txs, today, []);
    expect(next.closingDay).toBe(5);
    expect(next.dueDay).toBe(20);
    expect(next.overrides.map((o) => [o.period, o.closing, o.due])).toStrictEqual([
      ['2026-09', '2026-09-28', '2026-10-08'],
      ['2026-10', '2026-10-28', '2026-11-08'],
      ['2026-11', '2026-11-26', '2026-12-07'], // ya corregido: no se toca
    ]);
    // El pasado no se mueve; el abierto toma los días nuevos.
    expect(statementFor(next, date('2026-10-28'))).toBe('2026-10');
    expect(closingOf(next, ym('2026-12'))).toBe('2026-12-05');
  });

  it('una compra no migra a un período vecino al subir el día de cierre', () => {
    const base: Card = { ...card, closingDay: 5, dueDay: 15 };
    const txs = [purchase('1', '2026-10-20')];
    expect(statementFor(base, date('2026-10-20'))).toBe('2026-11');
    const next = setCardDays(base, { closingDay: 28, dueDay: 8 }, txs, today, []);
    expect(statementFor(next, date('2026-10-20'))).toBe('2026-11');
    expect(next.overrides.map((o) => o.period)).toStrictEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
  });

  it('sin compras de la tarjeta no fija nada', () => {
    expect(setCardDays(card, { closingDay: 5, dueDay: 15 }, [purchase('1', '2026-10-20', 'otra')], today, []).overrides).toStrictEqual([]);
  });

  it('valida los días', () => {
    expect(codeOf(() => setCardDays(card, { closingDay: 0, dueDay: 8 }, [], today, []))).toBe('invalid-day');
    expect(codeOf(() => setCardDays(card, { closingDay: 5, dueDay: 40 }, [], today, []))).toBe('invalid-day');
  });

  it('si rompe los cierres crecientes, se rechaza y no cambia la tarjeta', () => {
    // Diciembre corregido para cerrar el 2/1: con día aproximado 1, enero (calculado) cerraría el 1/1.
    const tight = setStatementDates(card, ym('2026-12'), '2027-01-02', '2027-01-12', []);
    expect(codeOf(() => setCardDays(tight, { closingDay: 1, dueDay: 8 }, [], today, []))).toBe('invalid-statement-dates');
    expect(tight.closingDay).toBe(28);
    expect(codeOf(() => setCardDays(tight, { closingDay: 5, dueDay: 8 }, [], today, []))).toBeUndefined();
  });
});

describe('lo pagado queda fijo (F4c)', () => {
  const dec = ym('2026-12');
  const jan = ym('2027-01');
  const today = date('2026-12-15'); // resumen abierto: 2026-12
  function paid(statement: YearMonth, cardId = 'k1'): CardPayment {
    return { id: `p-${statement}`, cardId, statement, date: date('2027-01-05'), debtCurrency: 'ARS', appliedMinor: 100 };
  }

  it('setStatementDates y clearStatementDates dan statement-paid con pagos en P o en P+1', () => {
    const fixed = setStatementDates(card, dec, '2026-12-26', '2027-01-06', []);
    for (const payments of [[paid(dec)], [paid(jan)]]) {
      expect(codeOf(() => setStatementDates(card, dec, '2026-12-27', '2027-01-06', payments))).toBe('statement-paid');
      expect(codeOf(() => clearStatementDates(fixed, dec, payments))).toBe('statement-paid');
    }
  });

  it('sin pagos, o con pagos de otro período u otra tarjeta, funcionan', () => {
    const others = [paid(ym('2026-11')), paid(ym('2027-02')), paid(dec, 'otra')];
    expect(codeOf(() => setStatementDates(card, dec, '2026-12-27', '2027-01-06', others))).toBeUndefined();
    expect(codeOf(() => clearStatementDates(card, dec, others))).toBeUndefined();
    expect(codeOf(() => setStatementDates(card, dec, '2026-12-27', '2027-01-06', []))).toBeUndefined();
  });

  it('setCardDays con un pago en el resumen abierto o uno posterior da statement-paid', () => {
    const input = { closingDay: 5, dueDay: 15 };
    expect(codeOf(() => setCardDays(card, input, [], today, [paid(dec)]))).toBe('statement-paid');
    expect(codeOf(() => setCardDays(card, input, [], today, [paid(jan)]))).toBe('statement-paid');
  });

  it('setCardDays con pagos solo en períodos cerrados funciona', () => {
    const input = { closingDay: 5, dueDay: 15 };
    const txs = [purchase('1', '2026-11-10')];
    const next = setCardDays(card, input, txs, today, [paid(ym('2026-11')), paid(ym('2026-10'))]);
    expect(next.closingDay).toBe(5);
    expect(codeOf(() => setCardDays(card, input, [], today, [paid(dec, 'otra')]))).toBeUndefined();
  });

  it('assertCanDeleteCard con pagos da in-use', () => {
    expect(codeOf(() => { assertCanDeleteCard('k1', [], [paid(dec)]); })).toBe('in-use');
    expect(() => { assertCanDeleteCard('k1', [], [paid(dec, 'otra')]); }).not.toThrow();
  });
});
