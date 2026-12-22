import { describe, expect, it } from 'vitest';
import { formatMoney, parseGaliciaVisa } from '../domain';
import { statementItems } from '../domain/galicia-visa.fixture';
import { installmentLabel, lineAmount, minimumAmounts, minimumLabel, pendingMinimumText, rateLabel } from './statement-text';

/** El valor, o falla el test si falta. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Falta un dato del fixture.');
  return value;
}

describe('textos del resumen', () => {
  const statement = parseGaliciaVisa(
    statementItems({
      consumos: [
        { date: '03-11-26', reference: 'UNO', voucher: '1', ars: 33_333_33 },
        { date: '04-11-26', reference: 'DOS', installment: '02/06', voucher: '2', ars: 1_00 },
        { date: '05-11-26', reference: 'TRES', voucher: '3', usd: 20_00 },
        { date: '06-11-26', reference: 'CUATRO', voucher: '4', ars: -5_00 },
      ],
    }),
  );
  const [one, two, three, four] = statement.lines;

  it('la cuota y el monto', () => {
    expect(installmentLabel(must(one))).toBe('En un pago');
    expect(installmentLabel(must(two))).toBe('Cuota 2 de 6');
    expect(lineAmount(must(one))).toBe(formatMoney({ amountMinor: 33_333_33, currency: 'ARS' }));
    expect(lineAmount(must(three))).toContain('20,00');
    expect(lineAmount(must(four))).toBe(`+ ${formatMoney({ amountMinor: 5_00, currency: 'ARS' })}`);
  });

  it('la cotización', () => {
    expect(rateLabel(1_450_000)).toBe('$ 1.450,000');
    expect(rateLabel(1_234_567)).toBe('$ 1.234,567');
  });

  it('el pago mínimo', () => {
    const ars = formatMoney({ amountMinor: 12_345_00, currency: 'ARS' });
    const usd = formatMoney({ amountMinor: 12_34, currency: 'USD' });
    expect(minimumAmounts(12_345_00, undefined)).toBe(ars);
    expect(minimumAmounts(12_345_00, 12_34)).toBe(`${ars} y ${usd}`);
    expect(minimumLabel(undefined, undefined)).toBe('');
    expect(minimumLabel(12_345_00, undefined)).toBe(`, pago mínimo ${ars}`);
  });

  it('el mínimo pendiente dice si ya se pagó una parte', () => {
    const ars = formatMoney({ amountMinor: 7_000_00, currency: 'ARS' });
    expect(pendingMinimumText({ minimumPaymentMinor: 7_000_00, partial: false })).toBe(`Pago mínimo: ${ars}`);
    expect(pendingMinimumText({ minimumPaymentMinor: 7_000_00, partial: true })).toBe(`Falta para el mínimo: ${ars}`);
  });
});
