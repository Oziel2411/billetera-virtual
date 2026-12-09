import { useState } from 'react';
import { useSession, useVault } from '../app';
import { CardsScreen } from './CardsScreen';
import { MonthList } from './MonthList';
import { QuickEntry } from './QuickEntry';

export function HomeScreen() {
  const { lock, persistence } = useSession();
  const { snapshot, store } = useVault();
  const [view, setView] = useState<'home' | 'cards'>('home');

  if (view === 'cards') {
    return (
      <CardsScreen
        snapshot={snapshot}
        store={store}
        onBack={() => {
          setView('home');
        }}
      />
    );
  }

  return (
    <main>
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
            Tarjetas
          </button>
          <button type="button" className="secondary" onClick={lock}>
            Bloquear
          </button>
        </div>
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
