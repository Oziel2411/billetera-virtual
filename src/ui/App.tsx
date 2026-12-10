import { SessionProvider, useSession } from '../app';
import { ErrorBoundary } from './ErrorBoundary';
import { HomeScreen } from './HomeScreen';
import { InstallScreen } from './InstallScreen';
import { SetupScreen } from './SetupScreen';
import { UnlockScreen } from './UnlockScreen';
import { UpdatePrompt } from './UpdatePrompt';

function Screen() {
  const { status } = useSession();
  switch (status) {
    case 'checking':
      return (
        <main>
          <p>Cargando…</p>
        </main>
      );
    case 'install-required':
      return <InstallScreen />;
    case 'setup':
      return <SetupScreen />;
    case 'locked':
      return <UnlockScreen />;
    case 'unlocked':
      return <HomeScreen />;
    case 'restoring':
      return (
        <main>
          <p role="status">Restaurando…</p>
        </main>
      );
    case 'storage-unavailable':
      return (
        <main>
          <h1>Almacenamiento no disponible</h1>
          <p className="error" role="alert">
            No se pudo abrir el almacenamiento del navegador. Si estás en una pestaña privada,
            abrí la app desde el ícono de inicio.
          </p>
        </main>
      );
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <SessionProvider>
        <Screen />
        <UpdatePrompt />
      </SessionProvider>
    </ErrorBoundary>
  );
}
