import type { Bytes } from '../crypto';

/** De a pedazos: pasarle a `fromCharCode` un arreglo grande entero excede el límite de argumentos. */
const CHUNK = 0x8000;

// Sin grupos: una clase de caracteres repetida no apila backtracking en un texto de varios MB.
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Base64 estándar, con relleno y sin espacios. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(start, start + CHUNK));
  }
  return btoa(binary);
}

/**
 * Decodificador estricto: `atob` a secas acepta espacios, saltos de línea y relleno de más.
 * Exige el alfabeto estándar, un largo múltiplo de 4, el relleno solo al final y la forma
 * canónica (los bits sobrantes en cero). Lanza `TypeError` si algo no cumple.
 */
export function base64ToBytes(text: string): Bytes {
  if (text.length % 4 !== 0 || !BASE64_RE.test(text)) {
    throw new TypeError('Base64 inválido.');
  }
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new TypeError('Base64 inválido.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  if (bytesToBase64(bytes) !== text) {
    throw new TypeError('Base64 inválido.');
  }
  return bytes;
}
