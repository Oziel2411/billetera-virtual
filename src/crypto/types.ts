/**
 * Bytes respaldados por un `ArrayBuffer` (no `SharedArrayBuffer`).
 * Web Crypto pide `BufferSource` con ese respaldo; `Uint8Array` a secas es
 * `Uint8Array<ArrayBufferLike>` y TS 6 no lo acepta.
 */
export type Bytes = Uint8Array<ArrayBuffer>;

/** Resultado de cifrar: IV propio de cada cifrado + texto cifrado (con tag GCM). */
export interface EncryptedPayload {
  readonly iv: Bytes;
  readonly ciphertext: Bytes;
}
