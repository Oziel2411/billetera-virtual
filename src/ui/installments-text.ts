import { formatMoney } from '../domain';
import type { Currency } from '../domain';

/** "3 cuotas de $ 30.000,00" o, con resto, "1 de $ 33.333,34 y 2 de $ 33.333,33". Vacío con menos de 2 cuotas. */
export function describeInstallments(amounts: readonly number[], currency: Currency): string {
  const first = amounts[0];
  const second = amounts[1];
  if (first === undefined || second === undefined) return '';
  const fmt = (amountMinor: number): string => formatMoney({ amountMinor, currency });
  if (first === second) return `${String(amounts.length)} cuotas de ${fmt(first)}`;
  return `1 de ${fmt(first)} y ${String(amounts.length - 1)} de ${fmt(second)}`;
}
