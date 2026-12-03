import { beforeAll, describe, expect, it } from 'vitest';
import {
  DecryptionError,
  KDF_ITERATIONS,
  aadFor,
  checkVerifier,
  createVerifier,
  decrypt,
  deriveKey,
  encrypt,
  generateSalt,
  passphraseLength,
} from './index';
import type { Bytes } from './index';

const PASSPHRASE = 'una frase larga para las pruebas';
const salt = generateSalt();
const aad = aadFor('gastos', '11111111-1111-4111-8111-111111111111');
let key: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  key = await deriveKey(PASSPHRASE, salt, KDF_ITERATIONS);
  otherKey = await deriveKey('otra frase totalmente distinta', salt, KDF_ITERATIONS);
});

describe('aead', () => {
  it('hace roundtrip de objetos anidados con ñ, tildes, emojis y enteros grandes', async () => {
    const value = {
      nota: 'Supermercado Día — ñandú 🧉💸',
      monto: Number.MAX_SAFE_INTEGER,
      anidado: { lista: [1, 2, { x: 'áéíóú' }], nulo: null, ok: true },
    };
    const payload = await encrypt(key, value, aad);
    expect(await decrypt(key, payload, aad)).toStrictEqual(value);
  });

  it('usa IV y ciphertext distintos para el mismo valor', async () => {
    const a = await encrypt(key, { x: 1 }, aad);
    const b = await encrypt(key, { x: 1 }, aad);
    expect(a.iv).not.toStrictEqual(b.iv);
    expect(a.ciphertext).not.toStrictEqual(b.ciphertext);
  });

  it('con otra clave: decrypt lanza DecryptionError y checkVerifier da false', async () => {
    const payload = await encrypt(key, { x: 1 }, aad);
    await expect(decrypt(otherKey, payload, aad)).rejects.toBeInstanceOf(DecryptionError);
    const verifier = await createVerifier(key);
    expect(await checkVerifier(key, verifier)).toBe(true);
    expect(await checkVerifier(otherKey, verifier)).toBe(false);
  });

  it('detecta un byte alterado en el ciphertext', async () => {
    const payload = await encrypt(key, { x: 1 }, aad);
    const ciphertext = new Uint8Array(payload.ciphertext);
    ciphertext[0] = (ciphertext[0] ?? 0) ^ 1;
    await expect(decrypt(key, { iv: payload.iv, ciphertext }, aad)).rejects.toMatchObject({
      name: 'DecryptionError',
      reason: 'auth',
    });
  });

  it('detecta un byte alterado en el IV', async () => {
    const payload = await encrypt(key, { x: 1 }, aad);
    const iv = new Uint8Array(payload.iv);
    iv[0] = (iv[0] ?? 0) ^ 1;
    await expect(decrypt(key, { iv, ciphertext: payload.ciphertext }, aad)).rejects.toBeInstanceOf(
      DecryptionError,
    );
  });

  it('rechaza un AAD distinto', async () => {
    const payload = await encrypt(key, { x: 1 }, aad);
    const otherAad = aadFor('gastos', '22222222-2222-4222-8222-222222222222');
    await expect(decrypt(key, payload, otherAad)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('encrypt(undefined) lanza TypeError', async () => {
    await expect(encrypt(key, undefined, aad)).rejects.toBeInstanceOf(TypeError);
  });

  it('distingue contenido que no es JSON como DecryptionError parse', async () => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const garbage = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aad },
        key,
        new TextEncoder().encode('{no es json'),
      ),
    );
    await expect(decrypt(key, { iv, ciphertext: garbage }, aad)).rejects.toMatchObject({
      reason: 'parse',
    });
  });
});

describe('claves', () => {
  it('la misma frase en NFC y NFD da la misma clave', async () => {
    const nfc = 'canción de año nuevo ñandú'.normalize('NFC');
    const nfd = nfc.normalize('NFD');
    expect(nfd).not.toBe(nfc);
    const keyNfc = await deriveKey(nfc, salt, KDF_ITERATIONS);
    const keyNfd = await deriveKey(nfd, salt, KDF_ITERATIONS);
    const payload = await encrypt(keyNfc, { x: 'ñ' }, aad);
    expect(await decrypt(keyNfd, payload, aad)).toStrictEqual({ x: 'ñ' });
  });

  it('la clave no es extraíble', async () => {
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });

  it('rechaza salt corto e iteraciones insuficientes', async () => {
    const short: Bytes = new Uint8Array(8);
    await expect(deriveKey(PASSPHRASE, short, KDF_ITERATIONS)).rejects.toBeInstanceOf(RangeError);
    await expect(deriveKey(PASSPHRASE, salt, 1000)).rejects.toBeInstanceOf(RangeError);
  });

  it('cuenta el largo de la frase en code points', () => {
    expect(passphraseLength('🧉'.repeat(11))).toBe(11);
    expect('🧉'.repeat(11).length).toBe(22);
  });
});
