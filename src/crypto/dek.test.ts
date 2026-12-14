import { beforeAll, describe, expect, it } from 'vitest';
import {
  DecryptionError,
  KDF_ITERATIONS,
  aadFor,
  decrypt,
  deriveFaceIdKek,
  deriveKey,
  encrypt,
  generateDek,
  generateSalt,
  unwrapDek,
  utf8Decode,
  wrapDek,
} from './index';

const PASSPHRASE = 'una frase larga para las pruebas';
let kek: CryptoKey;
let otherKek: CryptoKey;

beforeAll(async () => {
  const salt = generateSalt();
  kek = await deriveKey(PASSPHRASE, salt, KDF_ITERATIONS, ['wrapKey', 'unwrapKey']);
  otherKek = await deriveKey('otra frase totalmente distinta', salt, KDF_ITERATIONS, ['wrapKey', 'unwrapKey']);
});

describe('DEK envuelta', () => {
  it('ida y vuelta: la DEK desenvuelta descifra lo que cifró la original, y no es extraíble', async () => {
    const dek = await generateDek();
    expect(dek.extractable).toBe(true);
    const wrapped = await wrapDek(dek, kek, 'frase');
    expect(wrapped.iv).toHaveLength(12);
    expect(wrapped.ciphertext).toHaveLength(48);
    const unwrapped = await unwrapDek(wrapped, kek, 'frase', false);
    expect(unwrapped.extractable).toBe(false);
    const aad = aadFor('gastos', '11111111-1111-4111-8111-111111111111');
    const sealed = await encrypt(dek, { monto: 123 }, aad);
    expect(await decrypt(unwrapped, sealed, aad)).toStrictEqual({ monto: 123 });
  });

  it('con otra KEK falla con DecryptionError("auth")', async () => {
    const wrapped = await wrapDek(await generateDek(), kek, 'frase');
    await expect(unwrapDek(wrapped, otherKek, 'frase', false)).rejects.toMatchObject({
      name: 'DecryptionError',
      reason: 'auth',
    });
  });

  it('la copia de la frase no se puede pasar por la de Face ID (AAD por propósito)', async () => {
    const wrapped = await wrapDek(await generateDek(), kek, 'frase');
    await expect(unwrapDek(wrapped, kek, 'faceid', false)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('un byte alterado en la copia falla', async () => {
    const wrapped = await wrapDek(await generateDek(), kek, 'frase');
    const ciphertext = new Uint8Array(wrapped.ciphertext);
    ciphertext[5] = (ciphertext[5] ?? 0) ^ 1;
    await expect(unwrapDek({ iv: wrapped.iv, ciphertext }, kek, 'frase', false)).rejects.toBeInstanceOf(
      DecryptionError,
    );
  });
});

describe('AAD por versión', () => {
  it('v1 y v2 no se cruzan', async () => {
    const dek = await generateDek();
    const id = '11111111-1111-4111-8111-111111111111';
    expect(utf8Decode(aadFor('gastos', id, 1))).toBe(`billetera/v1/gastos/${id}`);
    expect(utf8Decode(aadFor('gastos', id))).toBe(`billetera/v2/gastos/${id}`);
    const sealed = await encrypt(dek, { x: 1 }, aadFor('gastos', id, 1));
    await expect(decrypt(dek, sealed, aadFor('gastos', id, 2))).rejects.toBeInstanceOf(DecryptionError);
  });
});

describe('KEK de Face ID (HKDF sobre la salida PRF)', () => {
  const prf = (fill: number) => new Uint8Array(32).fill(fill);

  it('la misma salida PRF da la misma KEK: envuelve con una y desenvuelve con la otra', async () => {
    const dek = await generateDek();
    const wrapped = await wrapDek(dek, await deriveFaceIdKek(prf(7)), 'faceid');
    const again = await deriveFaceIdKek(prf(7));
    expect(again.extractable).toBe(false);
    await expect(unwrapDek(wrapped, again, 'faceid', false)).resolves.toBeDefined();
  });

  it('otra salida PRF no desenvuelve', async () => {
    const wrapped = await wrapDek(await generateDek(), await deriveFaceIdKek(prf(7)), 'faceid');
    await expect(unwrapDek(wrapped, await deriveFaceIdKek(prf(8)), 'faceid', false)).rejects.toBeInstanceOf(
      DecryptionError,
    );
  });
});
