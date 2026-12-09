import { useSession, useVault } from '../app';
import { MonthList } from './MonthList';
import { QuickEntry } from './QuickEntry';

export function HomeScreen() {
  const { lock, persistence } = useSession();
  const { snapshot, store } = useVault();
  return (
    <main>
      <header className="home-header">
        <h1>Billetera</h1>
        <button type="button" className="secondary" onClick={lock}>
          Bloquear
        </button>
      </header>
      {persistence === 'denied' && (
        <p className="warning" role="alert">
          El navegador puede borrar los datos. Hacé backups.
        </p>
      )}
      <QuickEntry snapshot={snapshot} store={store} />
      <MonthList snapshot={snapshot} store={store} />
    </main>
  );
}
