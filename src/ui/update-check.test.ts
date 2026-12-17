// Buscar una versión nueva al volver a la app.
import { describe, expect, it } from 'vitest';
import { MIN_CHECK_INTERVAL_MS, checkForUpdatesOnReturn } from './update-check';

function setup(options: { installing?: unknown; online?: boolean } = {}) {
  let listener: (() => void) | null = null;
  const document = {
    visibilityState: 'hidden' as DocumentVisibilityState,
    addEventListener: (_type: string, fn: () => void) => {
      listener = fn;
    },
    removeEventListener: () => {
      listener = null;
    },
  };
  let time = 0;
  let updates = 0;
  const registration = {
    installing: options.installing ?? null,
    update: () => {
      updates++;
      return Promise.resolve();
    },
  };
  const stop = checkForUpdatesOnReturn(registration, {
    document: document as unknown as Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
    isOnline: () => options.online ?? true,
    now: () => time,
  });
  return {
    returnAfter(ms: number) {
      time += ms;
      document.visibilityState = 'visible';
      listener?.();
    },
    hide() {
      document.visibilityState = 'hidden';
      listener?.();
    },
    updates: () => updates,
    stop,
  };
}

describe('checkForUpdatesOnReturn', () => {
  it('busca una versión nueva al volver a la app', () => {
    const app = setup();
    app.returnAfter(MIN_CHECK_INTERVAL_MS);
    expect(app.updates()).toBe(1);
  });

  it('no busca al irse de la app', () => {
    const app = setup();
    app.hide();
    expect(app.updates()).toBe(0);
  });

  it('no busca más de una vez por minuto', () => {
    const app = setup();
    app.returnAfter(MIN_CHECK_INTERVAL_MS);
    app.returnAfter(1_000);
    expect(app.updates()).toBe(1);
    app.returnAfter(MIN_CHECK_INTERVAL_MS);
    expect(app.updates()).toBe(2);
  });

  it('no busca sin conexión ni mientras se instala una versión', () => {
    const offline = setup({ online: false });
    offline.returnAfter(MIN_CHECK_INTERVAL_MS);
    expect(offline.updates()).toBe(0);
    const installing = setup({ installing: {} });
    installing.returnAfter(MIN_CHECK_INTERVAL_MS);
    expect(installing.updates()).toBe(0);
  });

  it('deja de escuchar al pedírselo', () => {
    const app = setup();
    app.stop();
    app.returnAfter(MIN_CHECK_INTERVAL_MS);
    expect(app.updates()).toBe(0);
  });
});
