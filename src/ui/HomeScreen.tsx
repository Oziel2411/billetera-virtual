import { useEffect, useState } from 'react';
import { backupReminder, useSession, useVault } from '../app';
import { formatDayLabel, todayIn } from '../domain';
import { BackupScreen } from './BackupScreen';
import { BudgetBanner } from './BudgetBanner';
import { BudgetsScreen } from './BudgetsScreen';
import { CardsScreen } from './CardsScreen';
import { DuesBanner } from './DuesBanner';
import { GoalsScreen } from './GoalsScreen';
import { HistoryScreen } from './HistoryScreen';
import { ImportScreen } from './ImportScreen';
import { Icon } from './icons';
import type { IconName } from './icons';
import { QuickEntry } from './QuickEntry';
import { RecurringDue } from './RecurringDue';
import { RecurringScreen } from './RecurringScreen';
import { SettingsScreen } from './SettingsScreen';
import { SummaryScreen } from './SummaryScreen';
import { resetViewport } from './viewport';

type Module = 'entry' | 'history' | 'summary' | 'cards' | 'backup' | 'import' | 'settings' | 'recurring' | 'goals' | 'budgets';

/** Las pestañas del menú. Ajustes no es una: va arriba, al lado de Bloquear (docs/PLAN-F9.md, decisión 8). */
const MODULES: readonly { readonly id: Module; readonly label: string; readonly icon: IconName }[] = [
  { id: 'entry', label: 'Cargar', icon: 'plus' },
  { id: 'history', label: 'Historial', icon: 'list' },
  { id: 'summary', label: 'Resumen', icon: 'chart-pie' },
  { id: 'cards', label: 'Tarjetas', icon: 'credit-card' },
  { id: 'backup', label: 'Backup', icon: 'archive' },
  { id: 'import', label: 'Importar', icon: 'import' },
];

/** El armazón de la app desbloqueada: encabezado con el menú arriba y el módulo activo. */
export function HomeScreen() {
  const { lock, persistence, staged } = useSession();
  const { snapshot, store } = useVault();
  const [module, setModule] = useState<Module>('entry');

  // Se monta solo tras desbloquear, crear o restaurar: cierra el teclado y vuelve arriba (iOS).
  useEffect(() => {
    resetViewport();
  }, []);

  function go(target: Module): void {
    if (target === module) return;
    setModule(target);
    window.scrollTo(0, 0);
  }

  const reminder = backupReminder(snapshot.lastBackupOn, todayIn(new Date()));

  return (
    <>
      <header className="app-header">
        <div className="app-bar">
          <p className="app-name">Billetera</p>
          <div className="app-bar-actions">
            {!staged && (
              <button
                type="button"
                className="secondary icon-button"
                aria-current={module === 'settings' ? 'page' : undefined}
                onClick={() => {
                  go('settings');
                }}
              >
                <Icon name="settings" />
                <span className="visually-hidden">Ajustes</span>
              </button>
            )}
            <button type="button" className="secondary" onClick={lock}>
              <Icon name="lock" />
              Bloquear
            </button>
          </div>
        </div>
        {/* Con un backup abierto para restaurar no hay menú: se sale con Cancelar, que lo descarta. */}
        {!staged && (
          <nav className="module-nav" aria-label="Módulos">
            {MODULES.map((item) => (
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
        )}
      </header>

      {/* Cargar queda montado y oculto: lo que estabas cargando no se pierde al cambiar de módulo. */}
      <main className="home" hidden={module !== 'entry'}>
        <h1 className="visually-hidden">Cargar un movimiento</h1>
        {persistence === 'denied' && (
          <p className="warning" role="alert">
            El navegador puede borrar los datos. Hacé backups.
          </p>
        )}
        {reminder !== 'ok' && (
          <div className="warning backup-reminder" role="status">
            <p>
              {snapshot.lastBackupOn === null
                ? 'Todavía no hiciste ningún backup. Si el iPhone borra los datos, no hay forma de recuperarlos.'
                : `Tu último backup es del ${formatDayLabel(snapshot.lastBackupOn)}. Hacé uno nuevo.`}
            </p>
            <button
              type="button"
              onClick={() => {
                go('backup');
              }}
            >
              Hacer backup
            </button>
          </div>
        )}
        {/* F5: lo vencido de las reglas, arriba (docs/PLAN-F5.md, decisión 7). Sin menú nuevo. */}
        {!staged && <RecurringDue snapshot={snapshot} store={store} />}
        {/* F11: lo vencido y lo que vence pronto, antes que Presupuestos (docs/PLAN-F11.md, D13). */}
        {!staged && (
          <DuesBanner
            snapshot={snapshot}
            onOpen={() => {
              go('cards');
            }}
          />
        )}
        {/* F10: aviso si algún presupuesto del mes está cerca o pasado (docs/PLAN-F10.md, decisión 9). */}
        {!staged && (
          <BudgetBanner
            snapshot={snapshot}
            onOpen={() => {
              go('budgets');
            }}
          />
        )}
        <QuickEntry snapshot={snapshot} store={store} />
        {!staged && (
          <div className="home-extras">
            <button
              type="button"
              className="secondary recurring-open"
              onClick={() => {
                go('recurring');
              }}
            >
              Recurrentes
            </button>
            {/* F6: los objetivos, al lado de Recurrentes (docs/PLAN-F6.md, decisión 9). */}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                go('goals');
              }}
            >
              Objetivos
            </button>
            {/* F10: los presupuestos, al lado de Objetivos (docs/PLAN-F10.md, decisión 11). */}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                go('budgets');
              }}
            >
              Presupuestos
            </button>
          </div>
        )}
      </main>

      {module === 'history' && <HistoryScreen snapshot={snapshot} store={store} />}
      {module === 'summary' && <SummaryScreen snapshot={snapshot} />}
      {module === 'cards' && (
        <CardsScreen
          snapshot={snapshot}
          store={store}
          onOpenImport={() => {
            go('import');
          }}
          onOpenRecurring={() => {
            go('recurring');
          }}
        />
      )}
      {module === 'backup' && <BackupScreen snapshot={snapshot} />}
      {/* Como Cargar, queda montada y oculta: lo que estabas resolviendo no se pierde al mirar otra pestaña. */}
      <ImportScreen snapshot={snapshot} store={store} hidden={module !== 'import'} />
      {module === 'settings' && <SettingsScreen snapshot={snapshot} store={store} />}
      {module === 'recurring' && (
        <RecurringScreen
          snapshot={snapshot}
          store={store}
          onBack={() => {
            go('entry');
          }}
        />
      )}
      {module === 'budgets' && (
        <BudgetsScreen
          snapshot={snapshot}
          store={store}
          onBack={() => {
            go('entry');
          }}
        />
      )}
      {module === 'goals' && (
        <GoalsScreen
          snapshot={snapshot}
          store={store}
          onBack={() => {
            go('entry');
          }}
        />
      )}
    </>
  );
}
