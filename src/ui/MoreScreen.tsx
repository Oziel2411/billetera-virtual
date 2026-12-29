import { formatDayLabel } from '../domain';
import type { LocalDate } from '../domain';
import { Icon } from './icons';
import type { IconName } from './icons';
import type { Module } from './navigation';

interface MoreScreenProps {
  readonly lastBackupOn: LocalDate | null;
  readonly onOpen: (target: Module) => void;
}

interface Row {
  readonly id: Module;
  readonly label: string;
  readonly icon: IconName;
  readonly note?: string;
}

/** Lo que no entra en el menú de abajo, en tres grupos (docs/PLAN-R6.md, decisión 3). */
export function MoreScreen({ lastBackupOn, onOpen }: MoreScreenProps) {
  const sections: readonly { readonly title: string; readonly rows: readonly Row[] }[] = [
    {
      title: 'Tu plata',
      rows: [
        { id: 'summary', label: 'Resumen', icon: 'chart-pie' },
        { id: 'budgets', label: 'Presupuestos', icon: 'wallet' },
        { id: 'goals', label: 'Objetivos', icon: 'target' },
        { id: 'recurring', label: 'Recurrentes', icon: 'repeat' },
      ],
    },
    {
      title: 'Tus datos',
      rows: [
        { id: 'import', label: 'Importar', icon: 'import' },
        {
          id: 'backup',
          label: 'Backup',
          icon: 'archive',
          note: lastBackupOn === null ? 'Todavía no hiciste ninguno' : `Último: ${formatDayLabel(lastBackupOn)}`,
        },
      ],
    },
    { title: 'La app', rows: [{ id: 'settings', label: 'Ajustes', icon: 'settings' }] },
  ];

  return (
    <main className="more-screen">
      <h1 className="visually-hidden">Más</h1>
      {sections.map((section) => (
        <section key={section.title}>
          <h2 className="section-label">{section.title}</h2>
          <ul className="more-list">
            {section.rows.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className="more-row"
                  onClick={() => {
                    onOpen(row.id);
                  }}
                >
                  <Icon name={row.icon} />
                  <span className="more-text">
                    <span>{row.label}</span>
                    {row.note !== undefined && <span className="hint">{row.note}</span>}
                  </span>
                  <Icon name="chevron-right" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
