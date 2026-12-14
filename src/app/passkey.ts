// R2d: WebAuthn con la extensión PRF (docs/PLAN-R2cd.md §3). Módulo fino: lo que se puede probar
// sin navegador vive en `passkey-errors.ts` y en `vault.ts`.
//
// Regla del gesto (T13): cada función arma todo de forma sincrónica y lo PRIMERO que espera es el
// pedido de WebAuthn. Quien la llame tiene que hacerlo dentro del toque, sin ningún `await` antes.
import { PRF_SALT_BYTES } from '../crypto';
import type { Bytes } from '../crypto';
import { PasskeyUnsupportedError, PrfUnavailableError, toBytes } from './passkey-errors';

const PASSKEY_NAME = 'Billetera';
const TIMEOUT_MS = 60_000;

function random(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function passkeysSupported(): boolean {
  return typeof window !== 'undefined' && 'PublicKeyCredential' in window;
}

/** Una sal nueva para la PRF, en cada activación (T11). */
export function newPrfSalt(): Bytes {
  return random(PRF_SALT_BYTES);
}

/**
 * Crea la passkey de plataforma "Billetera" con PRF. Devuelve su id. Pide la PRF con `prfSalt`, igual
 * que la prueba que dio OK en el iPhone; si iOS devuelve una salida acá, se descarta: la clave sale
 * siempre de la lectura del paso 2.
 */
export async function createPasskey(prfSalt: Bytes): Promise<Bytes> {
  if (!passkeysSupported()) throw new PasskeyUnsupportedError();
  const credential = await navigator.credentials.create({
    publicKey: {
      rp: { id: location.hostname, name: PASSKEY_NAME },
      user: { id: random(16), name: PASSKEY_NAME, displayName: PASSKEY_NAME },
      challenge: random(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'required',
      },
      attestation: 'none',
      timeout: TIMEOUT_MS,
      extensions: { prf: { eval: { first: prfSalt } } },
    },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new PrfUnavailableError();
  const prf = credential.getClientExtensionResults().prf;
  const early = prf?.results?.first;
  if (early !== undefined) toBytes(early).fill(0);
  // `enabled: false` dice que no hay PRF; si no lo informa, lo dirá la lectura.
  if (prf?.enabled === false) throw new PrfUnavailableError();
  return new Uint8Array(credential.rawId.slice(0));
}

/**
 * Pide Face ID con esa passkey y devuelve la salida PRF para `prfSalt`. Quien la recibe la llena
 * de ceros apenas deriva la clave: nunca se guarda ni se muestra.
 */
export async function readPrf(credentialId: Bytes, prfSalt: Bytes): Promise<Bytes> {
  if (!passkeysSupported()) throw new PasskeyUnsupportedError();
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: credentialId }],
      userVerification: 'required',
      timeout: TIMEOUT_MS,
      extensions: { prf: { eval: { first: prfSalt } } },
    },
  });
  if (!(assertion instanceof PublicKeyCredential)) throw new PrfUnavailableError();
  const first = assertion.getClientExtensionResults().prf?.results?.first;
  if (first === undefined) throw new PrfUnavailableError();
  return toBytes(first);
}
