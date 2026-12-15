import { SessionProvider, useSession } from '../app';
import { ErrorBoundary } from './ErrorBoundary';
import { HomeScreen } from './HomeScreen';
import { InstallScreen } from './InstallScreen';
import { SetupScreen } from './SetupScreen';
import { StorageUnavailableScreen } from './StorageUnavailableScreen';
import { UnlockScreen } from './UnlockScreen';
import { UpdatePrompt } from './UpdatePrompt';
import { ViewerScreen } from './ViewerScreen';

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
    case 'viewing':
      return <ViewerScreen />;
    case 'storage-unavailable':
      return <StorageUnavailableScreen />;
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
