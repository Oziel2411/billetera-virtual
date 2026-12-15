// Textos de las reglas recurrentes (docs/PLAN-F5.md). Puros: se testean sin React.
import type { VaultSnapshot } from '../app';
import { formatMoney } from '../domain';
import type { Currency, RecurringRule, RecurringSchedule, TransactionSource } from '../domain';

const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

export const MONTH_OPTIONS: readonly { readonly value: number; readonly label: string }[] = MONTHS.map(
  (label, index) => ({ value: index + 1, label }),
);

/** "Todos los meses, el día 5" / "Todos los años, el 10 de marzo". Del 29 al 31 avisa del ajuste. */
export function scheduleText(schedule: RecurringSchedule): string {
  const day = String(schedule.day);
  if (schedule.frequency === 'monthly') {
    return schedule.day >= 29
      ? `Todos los meses, el día ${day} (o el último día del mes)`
      : `Todos los meses, el día ${day}`;
  }
  const month = MONTHS[(schedule.month ?? 1) - 1] ?? '';
  return `Todos los años, el ${day} de ${month}`;
}

/** El nombre de la cuenta o de la tarjeta. */
export function sourceName(source: TransactionSource, snapshot: VaultSnapshot): string {
  if (source.kind === 'account') {
    return snapshot.accounts.find((account) => account.id === source.accountId)?.name ?? 'Cuenta borrada';
  }
  return snapshot.cards.find((card) => card.id === source.cardId)?.name ?? 'Tarjeta borrada';
}

/** Por qué la regla no se puede confirmar hoy (algo archivado o borrado), o `null`. */
export function blockedReason(rule: RecurringRule, snapshot: VaultSnapshot): string | null {
  const { source, categoryId } = rule.template;
  const category = snapshot.categories.find((item) => item.id === categoryId);
  if (category === undefined) return 'la categoría ya no existe.';
  if (category.archived) return 'la categoría está archivada.';
  if (source.kind === 'account') {
    const account = snapshot.accounts.find((item) => item.id === source.accountId);
    if (account === undefined) return 'la cuenta ya no existe.';
    if (account.archived) return 'la cuenta está archivada.';
    return null;
  }
  const card = snapshot.cards.find((item) => item.id === source.cardId);
  if (card === undefined) return 'la tarjeta ya no existe.';
  if (card.archived) return 'la tarjeta está archivada.';
  return null;
}

export function money(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** "1 período atrasado más" / "3 períodos atrasados más". */
export function overdueText(count: number): string {
  return count === 1 ? 'Hay 1 período atrasado más.' : `Hay ${String(count)} períodos atrasados más.`;
}
