export interface AutoLockOptions {
  readonly idleMs?: number;
  readonly backgroundMs?: number;
  readonly now?: () => number;
}

/**
 * Política pura de auto-bloqueo con reloj inyectado. Compara timestamps (iOS congela
 * los timers en segundo plano). Bloquea tras `idleMs` de inactividad (>=) o si estuvo
 * oculta más de `backgroundMs` (>).
 */
export class AutoLockPolicy {
  private readonly idleMs: number;
  private readonly backgroundMs: number;
  private readonly now: () => number;
  private lastActivity: number;
  private hiddenAt: number | null = null;

  constructor({ idleMs = 300_000, backgroundMs = 60_000, now = () => Date.now() }: AutoLockOptions = {}) {
    this.idleMs = idleMs;
    this.backgroundMs = backgroundMs;
    this.now = now;
    this.lastActivity = now();
  }

  recordActivity(): void {
    this.lastActivity = this.now();
  }

  markHidden(): void {
    this.hiddenAt ??= this.now();
  }

  /** `true` = hay que bloquear. */
  markVisible(): boolean {
    const hiddenAt = this.hiddenAt;
    this.hiddenAt = null;
    const wasHiddenTooLong = hiddenAt !== null && this.now() - hiddenAt > this.backgroundMs;
    return wasHiddenTooLong || this.isIdleExpired();
  }

  isIdleExpired(): boolean {
    return this.now() - this.lastActivity >= this.idleMs;
  }
}
