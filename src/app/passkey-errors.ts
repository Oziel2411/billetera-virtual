// R2d: lógica pura alrededor de WebAuthn, sin DOM (se testea en node).

/** iOS no devolvió la salida PRF: sin ella no hay clave de Face ID. */
export class PrfUnavailableError extends Error {
  override readonly name = 'PrfUnavailableError';

  constructor() {
    super('Face ID no devolvió la clave (extensión PRF).');
  }
}

/** El navegador no tiene WebAuthn. */
export class PasskeyUnsupportedError extends Error {
  override readonly name = 'PasskeyUnsupportedError';

  constructor() {
    super('Este navegador no soporta passkeys.');
  }
}

/** Cancelaste Face ID, se venció el tiempo, o iOS no consideró el toque como un gesto tuyo. */
export function isPasskeyCancel(error: unknown): boolean {
  return error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'AbortError');
}

/** Copia cualquier `BufferSource` a bytes propios (con `ArrayBuffer`). */
export function toBytes(source: BufferSource): Uint8Array<ArrayBuffer> {
  if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
  const view = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  const copy = new Uint8Array(view.length);
  copy.set(view);
  return copy;
}
