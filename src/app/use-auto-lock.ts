import { useEffect } from 'react';
import { AutoLockPolicy } from './auto-lock';

const CHECK_INTERVAL_MS = 15_000;

/**
 * Conecta la política con eventos de actividad, visibilidad y un intervalo de respaldo.
 * `backgroundMs`: cuánto puede estar oculta (por defecto, el de `AutoLockPolicy`).
 */
export function useAutoLock(enabled: boolean, onLock: () => void, backgroundMs?: number): void {
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const policy = new AutoLockPolicy(backgroundMs === undefined ? {} : { backgroundMs });

    const onActivity = () => {
      if (policy.isIdleExpired()) {
        onLock();
      } else {
        policy.recordActivity();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        policy.markHidden();
      } else if (policy.markVisible()) {
        onLock();
      }
    };
    const interval = window.setInterval(() => {
      if (policy.isIdleExpired()) {
        onLock();
      }
    }, CHECK_INTERVAL_MS);

    window.addEventListener('pointerdown', onActivity);
    window.addEventListener('keydown', onActivity);
    window.addEventListener('touchstart', onActivity, { passive: true });
    window.addEventListener('wheel', onActivity, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
      window.removeEventListener('touchstart', onActivity);
      window.removeEventListener('wheel', onActivity);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, onLock, backgroundMs]);
}
