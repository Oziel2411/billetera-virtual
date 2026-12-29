import { useEffect, useState } from 'react';
import { useSession, useViewedBackup } from '../app';
import { formatDayLabel, monthOf } from '../domain';
import { CardsScreen } from './CardsScreen';
import { HistoryScreen } from './HistoryScreen';
import { Icon } from './icons';
import type { IconName } from './icons';
import { SummaryScreen } from './SummaryScreen';
import { resetViewport } from './viewport';

type ViewerModule = 'history' | 'summary' | 'cards';

/**
 * Las pestañas de la consulta: una lista blanca (docs/PLAN-F8b.md, decisiones 3 y 4). Una pantalla
 * nueva no aparece acá hasta que se agregue a propósito, aceptando `store: null`.
 */
const VIEWER_MODULES: readonly { readonly id: ViewerModule; readonly label: string; readonly icon: IconName }[] = [
  { id: 'history', label: 'Movimientos', icon: 'list' },
  { id: 'summary', label: 'Resumen', icon: 'chart-pie' },
  { id: 'cards', label: 'Tarjetas', icon: 'credit-card' },
];

/**
 * Un backup abierto en modo consulta (F8b). No recibe ningún `VaultStore`: las pantallas van con
 * `store={null}` y no dibujan nada que escriba.
 */
export function ViewerScreen() {
  const { closeViewing } = useSession();
  const { snapshot, exportedOn } = useViewedBackup();
  const [module, setModule] = useState<ViewerModule>('history');
  const backupMonth = monthOf(exportedOn);

  // Se monta al abrir el backup: cierra el teclado (la frase) y vuelve arriba (iOS).
  useEffect(() => {
    resetViewport();
  }, []);

  function go(target: ViewerModule): void {
    if (target === module) return;
    setModule(target);
    window.scrollTo(0, 0);
  }

  return (
    <>
      <header className="app-header">
        <div className="app-bar">
          <div className="viewer-title">
            <p className="app-name">Backup del {formatDayLabel(exportedOn)}</p>
            <p className="hint viewer-note">Solo lectura · no se guarda nada en este dispositivo</p>
          </div>
          <div className="app-bar-actions">
            <button type="button" className="secondary" onClick={closeViewing}>
              Cerrar
            </button>
          </div>
        </div>
        <nav className="module-nav viewer-nav" aria-label="Módulos">
          {VIEWER_MODULES.map((item) => (
            <button
              key={item.id}
              type="button"
              className="module-tab"
              aria-current={module === item.id ? 'page' : undefined}
              onClick={() => {
                go(item.id);
              }}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      </header>

      {module === 'history' && <HistoryScreen snapshot={snapshot} store={null} initialMonth={backupMonth} />}
      {module === 'summary' && <SummaryScreen snapshot={snapshot} initialMonth={backupMonth} />}
      {module === 'cards' && <CardsScreen snapshot={snapshot} store={null} />}
    </>
  );
}
