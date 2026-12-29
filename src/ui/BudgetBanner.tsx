import { useMemo } from 'react';
import type { VaultSnapshot } from '../app';
import { budgetLines, monthOf, todayIn } from '../domain';
import { bannerText } from './budget-text';
import { Icon } from './icons';

interface BudgetBannerProps {
  readonly snapshot: VaultSnapshot;
  readonly onOpen: () => void;
}

/**
 * El aviso de arriba de Inicio (docs/PLAN-F10.md, decisión 9): solo si en el mes actual hay algún
 * presupuesto cerca del tope o pasado. Se calcula en cada render: no escribe nada.
 */
export function BudgetBanner({ snapshot, onOpen }: BudgetBannerProps) {
  const month = monthOf(todayIn(new Date()));
  const text = useMemo(() => {
    if (snapshot.budgets.length === 0) return null;
    try {
      const lines = budgetLines(month, snapshot.budgets, snapshot.transactions, snapshot.cards, snapshot.categories);
      return bannerText(lines, month);
    } catch (e) {
      if (e instanceof RangeError) return null;
      throw e;
    }
  }, [month, snapshot.budgets, snapshot.transactions, snapshot.cards, snapshot.categories]);

  if (text === null) return null;
  return (
    <div className="warning budget-banner" role="status">
      <p>
        <Icon name="triangle-alert" />
        <span>{text}</span>
      </p>
      <button type="button" className="secondary" onClick={onOpen}>
        Ver
      </button>
    </div>
  );
}
