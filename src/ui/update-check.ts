/**
 * Busca una versión nueva cada vez que se vuelve a la app. El navegador solo lo hace al arrancar
 * desde cero: en el iPhone, una app que quedó abierta en segundo plano nunca mostraba el aviso.
 */

/** No pregunta al servidor más de una vez por minuto (volver a la app varias veces seguidas). */
export const MIN_CHECK_INTERVAL_MS = 60_000;

/** Lo que se usa del `ServiceWorkerRegistration`: alcanza para probarlo sin navegador. */
export interface UpdatableRegistration {
  readonly installing: unknown;
  update(): Promise<unknown>;
}

/** Lo que se usa de `document` y `navigator`. */
export interface UpdateCheckEnv {
  readonly document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  readonly isOnline: () => boolean;
  readonly now: () => number;
}

/**
 * Al volver a estar visible la app, pide al navegador que revise el service worker. Si hay uno
 * nuevo, el aviso "Hay una versión nueva" aparece como siempre. Devuelve cómo dejar de escuchar.
 */
export function checkForUpdatesOnReturn(registration: UpdatableRegistration, env: UpdateCheckEnv): () => void {
  let lastCheck = env.now();
  const onVisibility = () => {
    if (env.document.visibilityState !== 'visible') return;
    if (registration.installing !== null) return;
    if (!env.isOnline()) return;
    const now = env.now();
    if (now - lastCheck < MIN_CHECK_INTERVAL_MS) return;
    lastCheck = now;
    // Sin red o con el servidor caído falla: se vuelve a intentar la próxima vez.
    registration.update().catch(() => undefined);
  };
  env.document.addEventListener('visibilitychange', onVisibility);
  return () => {
    env.document.removeEventListener('visibilitychange', onVisibility);
  };
}
