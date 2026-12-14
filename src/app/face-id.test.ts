// R2d (docs/PLAN-R2cd.md §5, test 7): Face ID con una salida PRF falsa. WebAuthn no corre en node.
import { describe, expect, it } from 'vitest';
import { deriveFaceIdKek } from '../crypto';
import { MemoryAdapter } from '../storage';
import { FaceIdMismatchError, InvalidVaultError, WrongPassphraseError } from './errors';
import {
  changePassphrase,
  createVault,
  disableFaceId,
  enableFaceId,
  readFaceIdInfo,
  unlockVault,
  unlockVaultWithFaceId,
} from './vault';
import { VaultStore } from './vault-store';

const PASSPHRASE = 'una frase larga para las pruebas';
const ALLOWED = { standalone: true, allowBrowser: false } as const;
const CREDENTIAL = new Uint8Array([9, 8, 7, 6]);
const PRF_SALT = new Uint8Array(32).fill(3);
const prf = (fill: number) => new Uint8Array(32).fill(fill);

async function vaultWithFaceId(): Promise<MemoryAdapter> {
  const adapter = new MemoryAdapter();
  await createVault(adapter, PASSPHRASE, ALLOWED);
  await enableFaceId(adapter, PASSPHRASE, {
    credentialId: CREDENTIAL,
    prfSalt: PRF_SALT,
    kek: await deriveFaceIdKek(prf(7)),
  });
  return adapter;
}

describe('Face ID', () => {
  it('activar, y entrar con la misma salida PRF: abre la misma bóveda', async () => {
    const adapter = await vaultWithFaceId();
    expect(await readFaceIdInfo(adapter)).toStrictEqual({ credentialId: CREDENTIAL, prfSalt: PRF_SALT });
    const key = await unlockVaultWithFaceId(adapter, prf(7), CREDENTIAL);
    expect(key.extractable).toBe(false);
    await new VaultStore(adapter, key).load();
  });

  it('con otra salida PRF u otra passkey da FaceIdMismatchError', async () => {
    const adapter = await vaultWithFaceId();
    await expect(unlockVaultWithFaceId(adapter, prf(8), CREDENTIAL)).rejects.toBeInstanceOf(FaceIdMismatchError);
    await expect(unlockVaultWithFaceId(adapter, prf(7), new Uint8Array([1]))).rejects.toBeInstanceOf(
      FaceIdMismatchError,
    );
  });

  it('activar con la frase incorrecta no escribe nada', async () => {
    const adapter = new MemoryAdapter();
    await createVault(adapter, PASSPHRASE, ALLOWED);
    const before = await adapter.getMeta();
    await expect(
      enableFaceId(adapter, 'otra frase totalmente distinta', {
        credentialId: CREDENTIAL,
        prfSalt: PRF_SALT,
        kek: await deriveFaceIdKek(prf(7)),
      }),
    ).rejects.toBeInstanceOf(WrongPassphraseError);
    expect(await adapter.getMeta()).toStrictEqual(before);
    expect(await readFaceIdInfo(adapter)).toBeNull();
  });

  it('una sal PRF que no mide 32 bytes no se acepta', async () => {
    const adapter = new MemoryAdapter();
    await createVault(adapter, PASSPHRASE, ALLOWED);
    await expect(
      enableFaceId(adapter, PASSPHRASE, {
        credentialId: CREDENTIAL,
        prfSalt: new Uint8Array(16),
        kek: await deriveFaceIdKek(prf(7)),
      }),
    ).rejects.toBeInstanceOf(InvalidVaultError);
  });

  it('desactivar borra la copia: Face ID ya no abre, la frase sí', async () => {
    const adapter = await vaultWithFaceId();
    await disableFaceId(adapter);
    expect(await readFaceIdInfo(adapter)).toBeNull();
    const meta = await adapter.getMeta();
    expect(meta).not.toHaveProperty('faceId');
    await expect(unlockVaultWithFaceId(adapter, prf(7), CREDENTIAL)).rejects.toBeInstanceOf(FaceIdMismatchError);
    await expect(unlockVault(adapter, PASSPHRASE)).resolves.toBeDefined();
    // Desactivar dos veces no falla.
    await disableFaceId(adapter);
  });

  it('después de cambiar la frase, Face ID sigue entrando', async () => {
    const adapter = await vaultWithFaceId();
    await changePassphrase(adapter, PASSPHRASE, 'la frase nueva también es larga');
    await expect(unlockVaultWithFaceId(adapter, prf(7), CREDENTIAL)).resolves.toBeDefined();
  });
});
