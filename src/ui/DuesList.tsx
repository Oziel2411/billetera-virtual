import { useMemo } from 'react';
import type { VaultSnapshot } from '../app';
import { DUES_HORIZON_DAYS, formatDayLabel, todayIn, upcomingDues } from '../domain';
import type { DueItem, DueKind, DueState } from '../domain';
import { dueAmountText, dueStateText } from './dues-text';
import { Icon, IconBadge } from './icons';
import type { IconName } from './icons';
import { minimumAmounts } from './statement-text';

const KIND_ICONS: Record<DueKind, IconName> = { card: 'credit-card', credit: 'banknote', recurring: 'repeat' };

const STATE_CLASS: Record<DueState, string> = {
  overdue: 'status-danger',
  confirm: 'status-warning',
  today: 'status-warning',
  soon: 'status-warning',
  later: 'status-neutral',
};

/** El `id` del panel al que baja un vencimiento. */
export function dueTargetId(kind: Exclude<DueKind, 'recurring'>, id: string): string {
  return `due-${kind}-${id}`;
}

function DueContent({ item }: { readonly item: DueItem }) {
  return (
    <>
      <IconBadge name={KIND_ICONS[item.kind]} size="sm" />
      <span className="due-main">
        <span>{item.label}</span>
        <span className="hint">{formatDayLabel(item.date)}</span>
        {item.minimum !== undefined && (
          <span className="hint">
            Pago mínimo: {minimumAmounts(item.minimum.minimumPaymentMinor, item.minimum.minimumPaymentUsdMinor)}
          </span>
        )}
      </span>
      <span className="due-side">
        <span>{dueAmountText(item.amounts)}</span>
        <span className={`status-pill due-pill ${STATE_CLASS[item.state]}`}>
          {item.state !== 'later' && <Icon name="triangle-alert" />}
          {dueStateText(item)}
        </span>
      </span>
    </>
  );
}

interface DuesListProps {
  readonly snapshot: VaultSnapshot;
  /** `false` en modo consulta: la lista se ve sin botones. */
  readonly interactive: boolean;
  readonly onOpenRecurring?: (() => void) | undefined;
}

/** "Próximos vencimientos" (docs/PLAN-F11.md, D13): lo vencido primero y después lo que viene, a 30 días. */
export function DuesList({ snapshot, interactive, onOpenRecurring }: DuesListProps) {
  const today = todayIn(new Date());
  const { cards, transactions, cardPayments, recurringRules, categories, dueNoticeDays } = snapshot;
  const items = useMemo(() => {
    try {
      return upcomingDues({ cards, transactions, cardPayments, recurringRules, categories }, today, dueNoticeDays);
    } catch (e) {
      if (e instanceof RangeError) return null; // desborde
      throw e;
    }
  }, [today, cards, transactions, cardPayments, recurringRules, categories, dueNoticeDays]);

  function open(item: DueItem): void {
    if (item.kind === 'recurring') {
      onOpenRecurring?.();
      return;
    }
    const target = document.getElementById(dueTargetId(item.kind, item.id));
    target?.scrollIntoView({ block: 'start' });
    target?.focus({ preventScroll: true });
  }

  return (
    <section className="due-section" aria-labelledby="dues-title">
      <h2 id="dues-title">Próximos vencimientos</h2>
      {items === null ? (
        <p className="hint">No disponible</p>
      ) : items.length === 0 ? (
        <p className="hint">No tenés vencimientos en los próximos {DUES_HORIZON_DAYS} días.</p>
      ) : (
        <ul className="due-list">
          {items.map((item) => (
            <li key={`${item.kind}:${item.id}:${item.ref}`}>
              {interactive ? (
                <button type="button" className="due-row" onClick={() => { open(item); }}>
                  <DueContent item={item} />
                </button>
              ) : (
                <div className="due-row">
                  <DueContent item={item} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
