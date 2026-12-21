// Textos de los presupuestos (docs/PLAN-F10.md §4). Datos inventados.
import { describe, expect, it } from 'vitest';
import { budgetLevel, budgetPercent } from '../domain';
import type { Budget, BudgetLine, Category, Currency, YearMonth } from '../domain';
import {
  alertLines,
  amountsText,
  bannerText,
  installmentsText,
  otherCurrencyText,
  overTotalText,
  scopeName,
  statusText,
} from './budget-text';

const DEC = '2026-12' as YearMonth;
const JAN = '2027-01' as YearMonth;
const SUPER = '99999999-0000-4000-8000-000000000001';
const CATEGORIES: readonly Category[] = [
  { id: SUPER, name: 'Supermercado', icon: '🛒', kind: 'expense', archived: false },
  { id: 'vieja', name: 'Vieja', icon: '📦', kind: 'expense', archived: true },
];

function budget(scope: Budget['scope'], currency: Currency = 'ARS'): Budget {
  return { id: 'b', scope, currency, limits: [{ from: DEC, amountMinor: 1 }] };
}

function line(spentMinor: number, limitMinor: number, extra: Partial<BudgetLine> = {}): BudgetLine {
  return {
    budget: budget({ kind: 'category', categoryId: SUPER }),
    limitMinor,
    spentMinor,
    installmentsMinor: 0,
    remainingMinor: limitMinor - spentMinor,
    percent: budgetPercent(spentMinor, limitMinor),
    level: budgetLevel(spentMinor, limitMinor),
    otherCurrencyMinor: 0,
    ...extra,
  };
}

/** Los textos usan espacios duros de Intl y del %: se comparan con espacios comunes. */
function plain(text: string | null): string | null {
  return text === null ? null : text.replace(/\s/g, ' ');
}

describe('textos de una tarjeta', () => {
  it('montos y %', () => {
    expect(plain(amountsText(line(34_000_000, 40_000_000)))).toBe('$ 340.000,00 de $ 400.000,00 · 85 %');
  });

  it('cada estado, siempre con texto', () => {
    expect(plain(statusText(line(1_000_000, 10_000_000)))).toBe('Quedan $ 90.000,00');
    expect(plain(statusText(line(8_000_000, 10_000_000)))).toBe('Cerca del tope · quedan $ 20.000,00');
    expect(statusText(line(10_000_000, 10_000_000))).toBe('Llegaste al tope');
    expect(plain(statusText(line(10_000_001, 10_000_000)))).toBe('Te pasaste por $ 0,01');
  });

  it('cuotas y la otra moneda', () => {
    expect(installmentsText(line(1, 10))).toBeNull();
    expect(plain(installmentsText(line(2_000_000, 5_000_000, { installmentsMinor: 2_000_000 })))).toBe(
      'Incluye $ 20.000,00 de cuotas',
    );
    expect(otherCurrencyText(line(1, 10))).toBeNull();
    expect(plain(otherCurrencyText(line(0, 10, { otherCurrencyMinor: 2000 })))).toBe(
      'Además, US$ 20,00 en dólares, sin tope',
    );
    const usd = line(0, 10, { budget: budget({ kind: 'category', categoryId: SUPER }, 'USD'), otherCurrencyMinor: 150_000 });
    expect(plain(otherCurrencyText(usd))).toBe('Además, $ 1.500,00 en pesos, sin tope');
  });

  it('el nombre: categoría, archivada, borrada o total', () => {
    expect(scopeName(budget({ kind: 'category', categoryId: SUPER }), CATEGORIES)).toBe('Supermercado');
    expect(scopeName(budget({ kind: 'category', categoryId: 'vieja' }), CATEGORIES)).toBe('Vieja (archivada)');
    expect(scopeName(budget({ kind: 'category', categoryId: 'nada' }), CATEGORIES)).toBe('Categoría borrada');
    expect(scopeName(budget({ kind: 'total' }), CATEGORIES)).toBe('Total del mes');
  });

  it('topes por categoría por encima del total', () => {
    expect(plain(overTotalText(50_000_000, 'ARS'))).toBe('Los topes por categoría suman $ 500.000,00, más que el total');
  });
});

describe('el aviso de arriba de Cargar', () => {
  it('nada cerca ni pasado: null', () => {
    expect(bannerText([line(1, 10)], DEC)).toBeNull();
    expect(bannerText([], DEC)).toBeNull();
  });

  it('singular y plural', () => {
    expect(bannerText([line(10, 10), line(8, 10), line(9, 10)], DEC)).toBe(
      'Presupuestos de diciembre: 1 llegó al tope y 2 están cerca',
    );
    expect(bannerText([line(10, 10), line(11, 10)], DEC)).toBe('Presupuestos de diciembre: 2 llegaron al tope');
    expect(bannerText([line(8, 10)], DEC)).toBe('Presupuestos de diciembre: 1 está cerca');
  });
});

describe('la línea después de guardar', () => {
  it('con el mes en que cuenta, y "Ojo:" si cruzó un umbral', () => {
    const lines = [line(3_000_000, 40_000_000), { ...line(36_000_000, 45_000_000), budget: budget({ kind: 'total' }) }];
    expect(alertLines({ month: JAN, lines, crossed: false }, CATEGORIES).map(plain)).toStrictEqual([
      'Supermercado: $ 30.000,00 de $ 400.000,00 (7 %) en enero 2027',
      'Total del mes: $ 360.000,00 de $ 450.000,00 (80 %) en enero 2027',
    ]);
    expect(plain(alertLines({ month: DEC, lines, crossed: true }, CATEGORIES)[0] ?? '')).toBe(
      'Ojo: Supermercado: $ 30.000,00 de $ 400.000,00 (7 %) en diciembre 2026',
    );
  });
});
