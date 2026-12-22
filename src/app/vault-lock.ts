// Una sola ventana desbloqueada a la vez (revisión de F11b): gana la última que desbloquea. Con Web Locks: la
// ventana nueva le "roba" el lock a la vieja, que deja de escribir y se bloquea. Si no hay Web Locks o fallan, la
// app sigue como siempre: nunca se impide desbloquear.

/** Lo tiene la ventana desbloqueada. */
export const VAULT_LOCK = 'billetera-ventana';
/** Lo toma cada escritura y la lectura inicial: la ventana nueva espera a que termine la escritura de la vieja. */
export const WRITE_LOCK = 'billetera-escritura';
/** Cuánto espera la lectura inicial, o un guardado, a que otra ventana suelte el lock de escritura. */
export const LOAD_WAIT_MS = 3000;

/** Corre una tarea con el lock de escritura. Con `waitMs`, si no lo consigue a tiempo, la corre igual. */
export type WriteGate = <T>(task: () => Promise<T>, waitMs?: number) => Promise<T>;

export interface VaultLease {
  /** `undefined` sin Web Locks: el store escribe como siempre. */
  readonly gate: WriteGate | undefined;
  /** Suelta el lock (al bloquear). Se puede llamar más de una vez. */
  readonly release: () => void;
  /** Otra ventana se lo robó (aunque `onLost` haya llegado antes de que alguien lo escuchara). */
  readonly isLost: () => boolean;
  /** Se cumple cuando otra ventana se lo roba; si ya pasó, enseguida. Nunca, si se suelta o no hay lock. */
  readonly whenLost: () => Promise<void>;
}

const NEVER = new Promise<void>(() => undefined);
const NO_LEASE: VaultLease = { gate: undefined, release: () => undefined, isLost: () => false, whenLost: () => NEVER };

function lockManager(): LockManager | undefined {
  try {
    return typeof navigator === 'undefined' ? undefined : navigator.locks;
  } catch {
    return undefined;
  }
}

/**
 * La puerta de escritura. Con `waitMs`, si el lock no llega a tiempo la tarea corre igual: lo tiene una ventana
 * suspendida, que ya perdió la billetera. Después de un tope vencido no se vuelve a esperar: se toma el lock solo si
 * está libre (`ifAvailable`), así una ventana colgada no demora cada guardado. Cuando vuelve a estar libre, se
 * espera como siempre.
 */
function gateOf(locks: LockManager): WriteGate {
  const state = { stuck: false };
  return async <T>(task: () => Promise<T>, waitMs?: number): Promise<T> => {
    const holder: { ran: boolean } = { ran: false };
    const run = (): Promise<T> => {
      holder.ran = true;
      return task();
    };
    try {
      if (waitMs !== undefined && state.stuck) {
        return await locks.request(WRITE_LOCK, { mode: 'exclusive', ifAvailable: true }, (lock) => {
          if (lock !== null) state.stuck = false;
          return run();
        });
      }
      const options: LockOptions =
        waitMs === undefined ? { mode: 'exclusive' } : { mode: 'exclusive', signal: AbortSignal.timeout(waitMs) };
      const result = await locks.request(WRITE_LOCK, options, run);
      state.stuck = false;
      return result;
    } catch (error) {
      // Si la tarea ya corrió, su error es el que vale. Si no (tope vencido o Web Locks fallando), corre igual.
      if (holder.ran) throw error;
      if (waitMs !== undefined) state.stuck = true;
      return task();
    }
  };
}

/**
 * Toma el lock de la ventana, robándoselo a la que lo tenga. `onLost` se llama si después otra ventana se lo roba a
 * esta. Nunca lanza: sin Web Locks o si fallan, devuelve un permiso sin lock y la app sigue como siempre.
 */
export async function acquireVaultLease(
  onLost: () => void,
  /** `null`: sin Web Locks (para los tests). */
  locks: LockManager | null | undefined = lockManager(),
): Promise<VaultLease> {
  if (locks === undefined || locks === null) return NO_LEASE;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { granted: false, released: false, lost: false };
  let markLost: () => void = () => undefined;
  const lostPromise = new Promise<void>((resolve) => {
    markLost = resolve;
  });
  const granted = new Promise<boolean>((resolve) => {
    try {
      locks
        .request(VAULT_LOCK, { mode: 'exclusive', steal: true }, () => {
          state.granted = true;
          resolve(true);
          return held;
        })
        .catch(() => {
          resolve(false);
          // Solo si lo tuvo y no lo soltó: otra ventana se lo robó.
          if (state.granted && !state.released) {
            state.lost = true;
            markLost();
            onLost();
          }
        });
    } catch {
      resolve(false);
    }
  });
  if (!(await granted)) return NO_LEASE;
  return {
    gate: gateOf(locks),
    release: () => {
      state.released = true;
      release();
    },
    isLost: () => state.lost,
    whenLost: () => lostPromise,
  };
}
