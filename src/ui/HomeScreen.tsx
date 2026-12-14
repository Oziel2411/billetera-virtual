import { useEffect, useState } from 'react';
import { backupReminder, useSession, useVault } from '../app';
import { formatDayLabel, todayIn } from '../domain';
import { BackupScreen } from './BackupScreen';
import { CardsScreen } from './CardsScreen';
import { HistoryScreen } from './HistoryScreen';
import { Icon } from './icons';
import type { IconName } from './icons';
import { QuickEntry } from './QuickEntry';
import { SettingsScreen } from './SettingsScreen';
import { SummaryScreen } from './SummaryScreen';
import { resetViewport } from './viewport';

type Module = 'entry' | 'history' | 'summary' | 'cards' | 'backup' | 'settings';

const MODULES: readonly { readonly id: Module; readonly label: string; readonly icon: IconName }[] = [
  { id: 'entry', label: 'Cargar', icon: 'plus' },
  { id: 'history', label: 'Historial', icon: 'list' },
  { id: 'summary', label: 'Resumen', icon: 'chart-pie' },
  { id: 'cards', label: 'Tarjetas', icon: 'credit-card' },
  { id: 'backup', label: 'Backup', icon: 'archive' },
  { id: 'settings', label: 'Ajustes', icon: 'settings' },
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
          <button type="button" className="secondary" onClick={lock}>
            <Icon name="lock" />
            Bloquear
          </button>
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
        <QuickEntry snapshot={snapshot} store={store} />
      </main>

      {module === 'history' && <HistoryScreen snapshot={snapshot} store={store} />}
      {module === 'summary' && <SummaryScreen snapshot={snapshot} />}
      {module === 'cards' && <CardsScreen snapshot={snapshot} store={store} />}
      {module === 'backup' && <BackupScreen snapshot={snapshot} />}
      {module === 'settings' && <SettingsScreen />}
    </>
  );
}
