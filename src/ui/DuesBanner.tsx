import { useMemo } from 'react';
import type { VaultSnapshot } from '../app';
import { duesBanner, todayIn, upcomingDues } from '../domain';
import { duesBannerText } from './dues-text';
import { Icon } from './icons';
import { urgentDues } from './start-summary';

interface DuesBannerProps {
  readonly snapshot: VaultSnapshot;
  readonly onOpen: () => void;
}

/**
 * El aviso de una línea arriba de Inicio (docs/PLAN-F11.md, D13): solo lo vencido y las cuotas por confirmar;
 * lo que vence pronto está en "Próximos pagos". El detalle está en la lista de Tarjetas. No escribe nada.
 */
export function DuesBanner({ snapshot, onOpen }: DuesBannerProps) {
  const today = todayIn(new Date());
  const { cards, transactions, cardPayments, recurringRules, categories, credits, dueNoticeDays } = snapshot;
  const text = useMemo(() => {
    try {
      const input = { cards, transactions, cardPayments, recurringRules, categories, credits };
      return duesBannerText(duesBanner(urgentDues(upcomingDues(input, today, dueNoticeDays))), dueNoticeDays);
    } catch (e) {
      if (e instanceof RangeError) return null; // desborde: la lista dice "No disponible"
      throw e;
    }
  }, [today, cards, transactions, cardPayments, recurringRules, categories, credits, dueNoticeDays]);

  if (text === null) return null;
  return (
    <div className="warning due-banner" role="status">
      <p>
        <Icon name="triangle-alert" />
        <span>{text}</span>
      </p>
      <button type="button" className="secondary" onClick={onOpen}>
        Ver<span className="visually-hidden"> los vencimientos</span>
      </button>
    </div>
  );
}
