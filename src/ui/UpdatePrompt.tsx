import { useRegisterSW } from 'virtual:pwa-register/react';

export function UpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();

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
