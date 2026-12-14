// R2c: la app nueva abre lo que escribió la versión anterior (55ff274), sin armar nada con el
// código nuevo. Ver src/app/fixtures/golden-v1.ts.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { base64ToBytes } from '../backup';
import { DexieAdapter } from '../storage';
import type { EncryptedRecord, VaultMetaV1, WriteOp } from '../storage';
import { stageBackup } from './backup';
import {
  GOLDEN_V1_BACKUP,
  GOLDEN_V1_CARD_ID,
  GOLDEN_V1_META,
  GOLDEN_V1_PASSPHRASE,
  GOLDEN_V1_RECORDS,
} from './fixtures/golden-v1';
import { restoreVault, unlockVault } from './vault';
import { VaultStore } from './vault-store';

const ALLOWED = { standalone: true, allowBrowser: false } as const;

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function fresh(): DexieAdapter {
  const name = `golden-test-${String(Date.now())}-${String(counter++)}`;
  const adapter = new DexieAdapter(name);
  opened.push({ adapter, name });
  return adapter;
}

afterEach(async () => {
  for (const { adapter, name } of opened.splice(0)) {
    adapter.close();
    await Dexie.delete(name);
  }
});

function goldenMeta(): VaultMetaV1 {
  return {
    id: 'vault',
    salt: base64ToBytes(GOLDEN_V1_META.salt),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: GOLDEN_V1_META.iterations },
    cryptoVersion: 1,
    verifier: {
      iv: base64ToBytes(GOLDEN_V1_META.verifier.iv),
      ciphertext: base64ToBytes(GOLDEN_V1_META.verifier.ciphertext),
    },
  };
}

function goldenRecords(): EncryptedRecord[] {
  return GOLDEN_V1_RECORDS.map((r) => ({
    store: r.store,
    id: r.id,
    iv: base64ToBytes(r.iv),
    ciphertext: base64ToBytes(r.ciphertext),
  }));
}

/** Los mismos datos que cargó el generador, comparados por valor. */
function expectGoldenData(store: VaultStore): void {
  const snapshot = store.getSnapshot();
  expect(snapshot.cards.map((c) => [c.id, c.name, c.closingDay, c.dueDay])).toStrictEqual([
    [GOLDEN_V1_CARD_ID, 'Tarjeta de prueba', 10, 20],
  ]);
  const txs = [...snapshot.transactions].sort((a, b) => (a.date < b.date ? -1 : 1));
  expect(txs.map((t) => [t.date, t.amountMinor, t.currency, t.note])).toStrictEqual([
    ['2026-11-15', 300000, 'ARS', 'En cuotas'],
    ['2026-11-30', 123456, 'ARS', 'Compra de prueba'],
  ]);
  const inCuotas = txs[0];
  expect(inCuotas?.source).toMatchObject({ kind: 'card', cardId: GOLDEN_V1_CARD_ID, installments: 3 });
  expect(snapshot.cardPayments.map((p) => [p.cardId, p.statement, p.date, p.debtCurrency, p.appliedMinor])).toStrictEqual([
    [GOLDEN_V1_CARD_ID, '2026-11', '2026-12-05', 'ARS', 50000],
  ]);
  expect(snapshot.lastBackupOn).toBe('2026-12-01');
  expect(snapshot.accounts.length).toBeGreaterThan(0);
  expect(snapshot.categories.length).toBeGreaterThan(0);
}

describe('datos de la versión anterior (55ff274)', () => {
  it('la bóveda v1 se migra al desbloquear y conserva todos los datos', async () => {
    const adapter = fresh();
    await adapter.initMeta(goldenMeta());
    await adapter.transaction(goldenRecords().map((record): WriteOp => ({ type: 'put', record })));

    const key = await unlockVault(adapter, GOLDEN_V1_PASSPHRASE);
    expect((await adapter.getMeta())?.cryptoVersion).toBe(2);
    expect(await adapter.countRecords()).toBe(GOLDEN_V1_RECORDS.length);
    const store = new VaultStore(adapter, key);
    await store.load();
    expectGoldenData(store);
  });

  it('el backup formato 1 se valida, se restaura como v2 y abre con la misma frase', async () => {
    const staged = await stageBackup(new File([GOLDEN_V1_BACKUP], 'backup.json'), GOLDEN_V1_PASSPHRASE);
    expect(staged.meta.cryptoVersion).toBe(2);
    expect(staged.summary.exportedOn).toBe('2026-12-10');
    expect(staged.summary.counts.transactions).toBe(2);
    expect(staged.summary.counts.cards).toBe(1);

    const adapter = fresh();
    await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
    const key = await unlockVault(adapter, GOLDEN_V1_PASSPHRASE);
    const store = new VaultStore(adapter, key);
    await store.load();
    expectGoldenData(store);
  });
});
