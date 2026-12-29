import { useEffect, useState } from 'react';
import { useSession, useVault } from '../app';
import { monthOf, todayIn } from '../domain';
import { BackupScreen } from './BackupScreen';
import { BottomNav } from './BottomNav';
import { monthName } from './budget-text';
import { BudgetsScreen } from './BudgetsScreen';
import { CardsScreen } from './CardsScreen';
import { GoalsScreen } from './GoalsScreen';
import { HistoryScreen } from './HistoryScreen';
import { ImportScreen } from './ImportScreen';
import { Icon } from './icons';
import { MoreScreen } from './MoreScreen';
import { currentModule, goBack, openModule } from './navigation';
import type { Module, Tab, Trail } from './navigation';
import { QuickEntry } from './QuickEntry';
import { RecurringScreen } from './RecurringScreen';
import { SettingsScreen } from './SettingsScreen';
import { StartScreen } from './StartScreen';
import { SummaryScreen } from './SummaryScreen';
import { resetViewport } from './viewport';

/** "Diciembre". */
function currentMonthName(): string {
  const name = monthName(monthOf(todayIn(new Date())));
  return name.charAt(0).toUpperCase() + name.slice(1);
}

const TAB_TITLES: Record<Exclude<Tab, 'start'>, string> = {
  history: 'Movimientos',
  cards: 'Tarjetas y créditos',
  more: 'Más',
};

/** El armazón de la app desbloqueada: encabezado, el módulo activo y el menú de abajo. */
export function HomeScreen() {
  const { lock, persistence, staged } = useSession();
  const { snapshot, store } = useVault();
  const [trail, setTrail] = useState<Trail>(['start']);
  const module = currentModule(trail);
  const tab = trail[0];

  // Se monta solo tras desbloquear, crear o restaurar: cierra el teclado y vuelve arriba (iOS).
  useEffect(() => {
    resetViewport();
  }, []);

  function open(target: Module): void {
    setTrail(openModule(trail, target));
    window.scrollTo(0, 0);
  }

  function back(): void {
    setTrail(goBack(trail));
    window.scrollTo(0, 0);
  }

  // Con un backup abierto para restaurar no hay menú ni Volver: se sale con Cancelar, que lo descarta.
  const canGoBack = !staged && trail.length > 1;
  // Sin menú al cargar: en iOS un fixed puede subir con el teclado y tapar Guardar.
  const navVisible = !staged && module !== 'entry';
  const title = staged ? 'Billetera' : tab === 'start' ? currentMonthName() : TAB_TITLES[tab];

  return (
    <div className={navVisible ? 'app-shell with-nav' : 'app-shell'}>
      <header className="app-header">
        <div className="app-bar">
          {canGoBack ? (
            <button type="button" className="secondary app-back" onClick={back}>
              <Icon name={module === 'entry' ? 'x' : 'chevron-left'} />
              {module === 'entry' ? 'Cerrar' : 'Volver'}
            </button>
          ) : (
            <p className="app-name">{title}</p>
          )}
          <div className="app-bar-actions">
            <button type="button" className="secondary icon-button" onClick={lock}>
              <Icon name="lock" />
              <span className="visually-hidden">Bloquear</span>
            </button>
          </div>
        </div>
      </header>

      {/* Cargar queda montado y oculto: lo que estabas cargando no se pierde al cambiar de módulo. */}
      <main className="home" hidden={module !== 'entry'}>
        <h1 className="visually-hidden">Cargar un movimiento</h1>
        <QuickEntry snapshot={snapshot} store={store} />
      </main>

      {module === 'start' && (
        <StartScreen snapshot={snapshot} store={store} persistence={persistence} onOpen={open} />
      )}
      {module === 'history' && <HistoryScreen snapshot={snapshot} store={store} />}
      {module === 'summary' && <SummaryScreen snapshot={snapshot} showHeading />}
      {module === 'cards' && (
        <CardsScreen
          snapshot={snapshot}
          store={store}
          showHeading={false}
          onOpenImport={() => {
            open('import');
          }}
          onOpenRecurring={() => {
            open('recurring');
          }}
        />
      )}
      {module === 'more' && <MoreScreen lastBackupOn={snapshot.lastBackupOn} onOpen={open} />}
      {module === 'backup' && <BackupScreen snapshot={snapshot} />}
      {/* Como Cargar, queda montada y oculta: lo que estabas resolviendo no se pierde al mirar otra pestaña. */}
      <ImportScreen snapshot={snapshot} store={store} hidden={module !== 'import'} />
      {module === 'settings' && <SettingsScreen snapshot={snapshot} store={store} />}
      {module === 'recurring' && <RecurringScreen snapshot={snapshot} store={store} />}
      {module === 'budgets' && <BudgetsScreen snapshot={snapshot} store={store} />}
      {module === 'goals' && <GoalsScreen snapshot={snapshot} store={store} />}

      {navVisible && <BottomNav active={tab} exact={trail.length === 1} onOpen={open} />}
    </div>
  );
}
