import { useRegisterSW } from 'virtual:pwa-register/react';
import { checkForUpdatesOnReturn } from './update-check';

export function UpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    // Se registra una sola vez por carga de la app; escucha mientras la app esté abierta.
    onRegisteredSW: (_url, registration) => {
      if (registration === undefined) return;
      checkForUpdatesOnReturn(registration, {
        document,
        isOnline: () => navigator.onLine,
        now: () => Date.now(),
      });
    },
  });

  if (!needRefresh) {
    return null;
  }

  return (
    <div className="update-prompt" role="alert">
      <p>
        Hay una versión nueva. Actualizar bloquea la app y vas a tener que volver a ingresar tu
        frase.
      </p>
      <div className="actions">
        <button
          type="button"
          onClick={() => {
            void updateServiceWorker(true);
          }}
        >
          Actualizar
        </button>
        <button type="button" className="secondary" onClick={() => { setNeedRefresh(false); }}>
          Después
        </button>
      </div>
    </div>
  );
}
