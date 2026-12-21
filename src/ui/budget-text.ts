// Textos de los presupuestos (docs/PLAN-F10.md §4). Puros: se testean sin componentes.
import { formatMonthLabel, formatMoney } from '../domain';
import type { Budget, BudgetAlert, BudgetLine, Category, Currency, YearMonth } from '../domain';

export function budgetMoney(amountMinor: number, currency: Currency): string {
  return formatMoney({ amountMinor, currency });
}

/** "85 %", con espacio duro: el % no queda solo en una línea. */
export function percentText(percent: number): string {
  return `${String(percent)}\u00a0%`;
}

/** "Supermercado", "Supermercado (archivada)", "Categoría borrada" o "Total del mes". */
export function scopeName(budget: Budget, categories: readonly Category[]): string {
  if (budget.scope.kind === 'total') return 'Total del mes';
  const categoryId = budget.scope.categoryId;
  const category = categories.find((candidate) => candidate.id === categoryId);
  if (category === undefined) return 'Categoría borrada';
  return category.archived ? `${category.name} (archivada)` : category.name;
}

/** "$ 340.000,00 de $ 400.000,00 · 85 %". */
export function amountsText(line: BudgetLine): string {
  const currency = line.budget.currency;
  return `${budgetMoney(line.spentMinor, currency)} de ${budgetMoney(line.limitMinor, currency)} · ${percentText(line.percent)}`;
}

/** La línea del estado (decisión 7): siempre en texto, nunca solo con color. */
export function statusText(line: BudgetLine): string {
  const currency = line.budget.currency;
  if (line.level === 'reached') {
    return line.remainingMinor === 0
      ? 'Llegaste al tope'
      : `Te pasaste por ${budgetMoney(-line.remainingMinor, currency)}`;
  }
  const left = budgetMoney(line.remainingMinor, currency);
  return line.level === 'near' ? `Cerca del tope · quedan ${left}` : `Quedan ${left}`;
}

/** "Incluye $ 20.000,00 de cuotas" (decisión 6), o `null` si no hay cuotas. */
export function installmentsText(line: BudgetLine): string | null {
  if (line.installmentsMinor === 0) return null;
  return `Incluye ${budgetMoney(line.installmentsMinor, line.budget.currency)} de cuotas`;
}

/** "Además, US$ 20,00 en dólares, sin tope" (decisión 4), o `null`. */
export function otherCurrencyText(line: BudgetLine): string | null {
  if (line.otherCurrencyMinor === 0) return null;
  const other: Currency = line.budget.currency === 'ARS' ? 'USD' : 'ARS';
  return `Además, ${budgetMoney(line.otherCurrencyMinor, other)} en ${other === 'USD' ? 'dólares' : 'pesos'}, sin tope`;
}

/** El nombre del mes sin el año: "diciembre". */
export function monthName(month: YearMonth): string {
  return formatMonthLabel(month).split(' ')[0] ?? '';
}

/**
 * El aviso de arriba de Cargar (decisión 9): "Presupuestos de diciembre: 1 llegó al tope y 2 están cerca".
 * `null` si no hay nada cerca ni pasado.
 */
export function bannerText(lines: readonly BudgetLine[], month: YearMonth): string | null {
  const reached = lines.filter((line) => line.level === 'reached').length;
  const near = lines.filter((line) => line.level === 'near').length;
  if (reached === 0 && near === 0) return null;
  const parts: string[] = [];
  if (reached > 0) parts.push(reached === 1 ? '1 llegó al tope' : `${String(reached)} llegaron al tope`);
  if (near > 0) parts.push(near === 1 ? '1 está cerca' : `${String(near)} están cerca`);
  return `Presupuestos de ${monthName(month)}: ${parts.join(' y ')}`;
}

/**
 * Las líneas que se suman al "Guardado" de Cargar (decisión 9): "Supermercado: $ 340.000,00 de $ 400.000,00
 * (85 %) en diciembre 2026". Si el gasto cruzó un umbral, la primera empieza con "Ojo:".
 */
export function alertLines(alert: BudgetAlert, categories: readonly Category[]): string[] {
  const month = formatMonthLabel(alert.month);
  return alert.lines.map((line, index) => {
    const currency = line.budget.currency;
    const text = `${scopeName(line.budget, categories)}: ${budgetMoney(line.spentMinor, currency)} de ${budgetMoney(
      line.limitMinor,
      currency,
    )} (${percentText(line.percent)}) en ${month}`;
    return index === 0 && alert.crossed ? `Ojo: ${text}` : text;
  });
}

/** "Los topes por categoría suman $ X, más que el total" (decisión 3). */
export function overTotalText(sumMinor: number, currency: Currency): string {
  return `Los topes por categoría suman ${budgetMoney(sumMinor, currency)}, más que el total`;
}
