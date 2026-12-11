import { useState } from 'react';
import { backupReminder, useSession, useVault } from '../app';
import { formatDayLabel, todayIn } from '../domain';
import { BackupScreen } from './BackupScreen';
import { CardsScreen } from './CardsScreen';
import { Icon } from './icons';
import { MonthList } from './MonthList';
import { QuickEntry } from './QuickEntry';

export function HomeScreen() {
  const { lock, persistence } = useSession();
  const { snapshot, store } = useVault();
  const [view, setView] = useState<'home' | 'cards' | 'backup'>('home');

  const goHome = () => {
    setView('home');
  };

  if (view === 'cards') {
    return <CardsScreen snapshot={snapshot} store={store} onBack={goHome} />;
  }
  if (view === 'backup') {
    return <BackupScreen snapshot={snapshot} onBack={goHome} />;
  }

  const reminder = backupReminder(snapshot.lastBackupOn, todayIn(new Date()));
  const openBackup = () => {
    setView('backup');
  };

  return (
    <main className="home">
      <header className="home-header">
        <h1>Billetera</h1>
        <div className="header-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setView('cards');
            }}
          >
            <Icon name="credit-card" />
            Tarjetas
          </button>
          <button type="button" className="secondary" onClick={openBackup}>
            <Icon name="archive" />
            Backup
          </button>
          <button type="button" className="secondary" onClick={lock}>
            <Icon name="lock" />
            Bloquear
          </button>
        </div>
      </header>
      {persistence === 'denied' && (
        <p className="warning" role="alert">
          El navegador puede borrar los datos. Hacé backups.
        </p>
      )}
      {reminder !== 'ok' && (
        <div className="warning backup-reminder" role="status">
          <p>
            {snapshot.lastBackupOn === null
              ?'Todavía no hiciste ningún backup. Si el iPhone borra los datos, no hay forma de recuperarlos.'
              : `Tu último backup es del ${formatDayLabel(snapshot.lastBackupOn)}. Hacé uno nuevo.`}
          </p>
          <button type="button" onClick={openBackup}>
            Hacer backup
          </button>
        </div>
      )}
      <QuickEntry snapshot={snapshot} store={store} />
      <MonthList snapshot={snapshot} store={store} />
    </main>
  );
}
