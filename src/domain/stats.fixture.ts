// Dataset fijo e INVENTADO para los tests de F7 (docs/PLAN-F7.md §4). Ningún dato real.
import { monthOf, parseLocalDate } from './dates';
import type { YearMonth } from './dates';
import type { Card } from './card';
import type { Category } from './category';
import type { Currency } from './money';
import type { Transaction, TransactionSource } from './transaction';

export const SUPER: Category = { id: 'c-super', name: 'Súper', icon: '🛒', kind: 'expense', archived: false };
export const RESTO: Category = { id: 'c-resto', name: 'Resto', icon: '🍽️', kind: 'expense', archived: false };
export const SUELDO: Category = { id: 'c-sueldo', name: 'Sueldo', icon: '💼', kind: 'income', archived: false };
export const CATEGORIES: readonly Category[] = [SUPER, RESTO, SUELDO];

// Cierra el 28: una compra del 20/10 va al resumen de octubre; una del 29/11, al de diciembre.
export const VISA: Card = { id: 'k-visa', name: 'Visa', closingDay: 28, dueDay: 8, archived: false, overrides: [] };
export const CARDS: readonly Card[] = [VISA];

export function ym(text: string): YearMonth {
  return monthOf(parseLocalDate(`${text}-01`));
}

const account: TransactionSource = { kind: 'account', accountId: 'a-efectivo' };
const visa = (installments: number): TransactionSource => ({ kind: 'card', cardId: VISA.id, installments });

export function tx(
  id: string,
  date: string,
  amountMinor: number,
  categoryId: string,
  source: TransactionSource = account,
  currency: Currency = 'ARS',
): Transaction {
  return { id, date: parseLocalDate(date), amountMinor, currency, categoryId, note: '', source };
}

/**
 * Valores esperados, calculados a mano (en centavos):
 *
 * | Mes      | Flujo ARS (ingr. / gasto) | Consumo ARS (ingr. / gasto) | USD flujo / consumo |
 * |----------|---------------------------|-----------------------------|---------------------|
 * | oct 2026 | 200000 / 53001            | 200000 / 59001              | 0 / 0               |
 * | nov 2026 | 200000 / 53000            | 200000 / 172000             | 0 / 0               |
 * | dic 2026 | 250000 / 55700            | 250000 / 35700              | 10000 / 60000       |
 * | ene 2027 | 0 / 15000                 | vacío                       | 10000 / 0           |
 * | feb–may  | 0 / 10000                 | vacío                       | 10000 / 0           |
 * | jun–oct  | 0 / 10000                 | vacío                       | 0 / 0               |
 *
 * Sumando todos los meses: 266701 ARS y 60000 USD de gasto en las dos vistas.
 */
export const DATASET: readonly Transaction[] = [
  tx('f01', '2026-10-05', 200000, SUELDO.id),
  tx('f02', '2026-10-15', 50000, SUPER.id),
  tx('f03', '2026-10-20', 9001, RESTO.id, visa(3)), // 3001 oct, 3000 nov, 3000 dic
  tx('f04', '2026-11-05', 200000, SUELDO.id),
  tx('f05', '2026-11-10', 40000, SUPER.id),
  tx('f06', '2026-11-29', 12000, SUPER.id, visa(1)), // después del cierre: resumen de diciembre
  tx('f07', '2026-11-15', 120000, RESTO.id, visa(12)), // 10000 por mes, nov 2026 a oct 2027
  tx('f08', '2026-12-03', 250000, SUELDO.id),
  tx('f09', '2026-12-04', 30000, SUPER.id),
  tx('f10', '2026-12-10', 60000, SUPER.id, visa(6), 'USD'), // US$ 100 por mes, dic 2026 a may 2027
  tx('f11', '2026-12-12', 700, SUPER.id, { kind: 'card', cardId: 'k-no-existe', installments: 1 }), // por fecha
  tx('f12', '2026-12-13', 400, 'c-no-existe'), // sin categoría válida: no suma
  tx('f13', '2026-12-29', 5000, SUPER.id, visa(1)), // después del cierre: resumen de enero
];
