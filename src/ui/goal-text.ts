// Textos de los objetivos de ahorro (docs/PLAN-F6.md §5). Puros: se testean sin React.
import { CURRENCIES, formatDayLabel, formatMoney, formatMonthLabel } from '../domain';
import type { Currency, Goal, GoalMovement, GoalProgress } from '../domain';

export function goalMoney(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** "35 %", o "menos de 1 %" si hay algo ahorrado y el % da 0. Con espacio duro: el % no queda solo en una línea. */
export function percentText(progress: GoalProgress): string {
  if (progress.percent === 0 && progress.savedMinor > 0) return 'menos de 1\u00a0%';
  return `${String(progress.percent)}\u00a0%`;
}

/** "$ 350.000,00 de $ 1.000.000,00 · 35 %". */
export function amountsText(goal: Goal, progress: GoalProgress): string {
  return `${goalMoney(progress.savedMinor, goal.currency)} de ${goalMoney(goal.targetMinor, goal.currency)} · ${percentText(progress)}`;
}

/** Las líneas del estado, debajo de la barra. */
export function statusLines(goal: Goal, progress: GoalProgress): string[] {
  const money = (amountMinor: number): string => goalMoney(amountMinor, goal.currency);
  switch (progress.status) {
    case 'done': {
      const extra = progress.savedMinor - goal.targetMinor;
      return extra > 0 ? ['¡Llegaste!', `Tenés ${money(extra)} de más.`] : ['¡Llegaste!'];
    }
    case 'no-deadline':
      return [`Sin fecha · faltan ${money(progress.remainingMinor)}`];
    case 'overdue':
      return goal.deadline === undefined
        ? [`Faltan ${money(progress.remainingMinor)}`]
        : [`Venció en ${formatMonthLabel(goal.deadline)} · faltan ${money(progress.remainingMinor)}`];
    case 'active': {
      const monthly = progress.monthlyMinor ?? 0;
      const months = progress.monthsLeft ?? 1;
      const deadline = goal.deadline === undefined ? '' : `Para ${formatMonthLabel(goal.deadline)} · `;
      const when = months === 1 ? 'este mes' : `${String(months)} meses`;
      const head = months === 1 ? `${deadline}${money(monthly)} este mes` : `${deadline}${money(monthly)} por mes (${when})`;
      return [head, thisMonthText(progress, goal.currency)];
    }
    default: {
      const _exhaustive: never = progress.status;
      return _exhaustive;
    }
  }
}

/** "Este mes: $ 40.000,00 de $ 100.000,00", "Este mes, listo" o "Este mes retiraste $ X". */
export function thisMonthText(progress: GoalProgress, currency: Currency): string {
  const monthly = progress.monthlyMinor ?? 0;
  if (progress.thisMonthMinor < 0) return `Este mes retiraste ${goalMoney(-progress.thisMonthMinor, currency)}.`;
  if (progress.thisMonthMinor >= monthly) return 'Este mes, listo.';
  return `Este mes: ${goalMoney(progress.thisMonthMinor, currency)} de ${goalMoney(monthly, currency)}`;
}

/** "En objetivos: $ 350.000,00 · US$ 1.200,00", solo con las monedas que hay. `null` si no hay nada. */
export function totalsText(totals: Record<Currency, number>, currencies: ReadonlySet<Currency>): string | null {
  const parts = CURRENCIES.filter((currency) => currencies.has(currency)).map((currency) => goalMoney(totals[currency], currency));
  return parts.length === 0 ? null : `En objetivos: ${parts.join(' · ')}`;
}

/** "Aporte · lun 14 dic · $ 100.000,00 · aguinaldo". */
export function movementText(movement: GoalMovement, currency: Currency): string {
  const kind = movement.kind === 'deposit' ? 'Aporte' : 'Retiro';
  const parts = [kind, formatDayLabel(movement.date), goalMoney(movement.amountMinor, currency)];
  if (movement.note !== '') parts.push(movement.note);
  return parts.join(' · ');
}

/** Los movimientos, los más nuevos primero (por fecha y, en el mismo día, el último cargado primero). */
export function movementsNewestFirst(movements: readonly GoalMovement[]): GoalMovement[] {
  const order = new Map(movements.map((movement, index) => [movement.id, index]));
  return [...movements].sort(
    (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (order.get(b.id) ?? 0) - (order.get(a.id) ?? 0)),
  );
}

/** "Juntaste $ 700.000,00 de $ 700.000,00". */
export function doneText(goal: Goal, savedMinor: number): string {
  return `Juntaste ${goalMoney(savedMinor, goal.currency)} de ${goalMoney(goal.targetMinor, goal.currency)}`;
}

/** Los años del selector de fecha: desde el de hoy, por 30 años (y el de la fecha guardada, si es anterior). */
/**
 * El año que va con el mes elegido (F6): si es el año actual y el mes ya pasó, el año que viene.
 * Así en diciembre elegir "marzo" no da error por quedar en el pasado.
 */
export function yearForMonth(month: number, year: number, today: string): number {
  const currentYear = parseInt(today.slice(0, 4), 10);
  const currentMonth = parseInt(today.slice(5, 7), 10);
  if (month !== 0 && year === currentYear && month < currentMonth) return currentYear + 1;
  return year;
}

export function yearOptions(currentYear: number, keep: number | null): number[] {
  const years = Array.from({ length: 31 }, (_, index) => currentYear + index).filter((year) => year <= 2100);
  if (keep !== null && !years.includes(keep)) years.unshift(keep);
  return years;
}
