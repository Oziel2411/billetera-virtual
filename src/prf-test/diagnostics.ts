// R2b: lógica pura de la prueba de Face ID (WebAuthn PRF). Sin DOM, para poder testearla en node.

export interface UaVersions {
  /** Del token `OS 18_2` (iPhone/iPad). Desde iOS 26 Safari lo congela en 18.6. */
  readonly os: string | null;
  /** Del token `Version/18.2` (Safari). Puede faltar en las apps de la pantalla de inicio. */
  readonly safari: string | null;
  readonly device: 'iPhone' | 'iPad' | 'Mac' | 'otro';
}

export function parseUaVersions(ua: string): UaVersions {
  const os = /\bOS (\d+)_(\d+)(?:_(\d+))?\b/.exec(ua);
  const safari = /\bVersion\/(\d+(?:\.\d+)*)/.exec(ua);
  const device = ua.includes('iPhone')
    ? 'iPhone'
    : ua.includes('iPad')
      ? 'iPad'
      : ua.includes('Macintosh')
        ? 'Mac'
        : 'otro';
  let osVersion: string | null = null;
  if (os !== null && os[1] !== undefined && os[2] !== undefined) {
    osVersion = os[3] === undefined ? `${os[1]}.${os[2]}` : `${os[1]}.${os[2]}.${os[3]}`;
  }
  return { os: osVersion, safari: safari?.[1] ?? null, device };
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Los primeros 4 bytes en hexa (8 caracteres) de un digest: alcanza para comparar a ojo. */
export function shortHex(digest: Uint8Array): string {
  return Array.from(digest.subarray(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Resumen corto de un valor secreto: nunca se muestra el valor, solo esto. */
export async function shortHash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return shortHex(digest);
}

export function describeError(e: unknown): string {
  if (e instanceof Error) {
    return e.message === '' ? e.name : `${e.name}: ${e.message}`;
  }
  if (typeof e === 'string') return e;
  return 'Error desconocido';
}

/** Una pista en castellano para los errores típicos de WebAuthn. */
export function errorHint(e: unknown): string | null {
  if (!(e instanceof Error)) return null;
  switch (e.name) {
    case 'NotAllowedError':
      return 'Cancelaste, se venció el tiempo o iOS no dejó pedir Face ID. Probá de nuevo con un toque.';
    case 'InvalidStateError':
      return 'Ya hay una passkey de esta prueba en el dispositivo.';
    case 'NotSupportedError':
      return 'El navegador no soporta lo que se pidió.';
    case 'SecurityError':
      return 'El dominio de la página no coincide con el de la passkey.';
    case 'AbortError':
      return 'Se interrumpió el pedido.';
    default:
      return null;
  }
}

export type Verdict = 'pending' | 'equal' | 'different';

export function verdict(first: Uint8Array | null, second: Uint8Array | null): Verdict {
  if (first === null || second === null) return 'pending';
  return bytesEqual(first, second) ? 'equal' : 'different';
}

export function verdictText(v: Verdict): string {
  switch (v) {
    case 'pending':
      return 'Faltan lecturas: hacé la primera y la segunda.';
    case 'equal':
      return '✅ PRF funciona: las dos lecturas dieron lo mismo.';
    case 'different':
      return '❌ Las dos lecturas dieron distinto.';
  }
}

/** Copia cualquier BufferSource a un Uint8Array propio. */
export function toBytes(source: BufferSource): Uint8Array<ArrayBuffer> {
  if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
  const view = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  const copy = new Uint8Array(view.length);
  copy.set(view);
  return copy;
}
