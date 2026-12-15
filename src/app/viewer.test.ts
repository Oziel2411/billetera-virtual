// F8b (docs/PLAN-F8b.md §5, tests 6 a 9): abrir un backup en modo consulta, sin IndexedDB.
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, backupAad, serializeEnvelope } from '../backup';
import { encrypt } from '../crypto';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, SETTINGS_ID, parseLocalDate } from '../domain';
import type { TransactionInput } from '../domain';
import { MemoryAdapter } from '../storage';
import type { VaultMetaV2 } from '../storage';
import { sealBackup, stageBackupWithKey } from './backup';
import { ReadOnlyVaultError, UnsupportedDataVersionError } from './errors';
import { createVault } from './vault';
import { DATA_VERSION, VaultStore } from './vault-store';
import type { VaultSnapshot } from './vault-store';
import { openViewer } from './viewer';

const PASSPHRASE = 'una frase larga para las pruebas';
const ALLOWED = { standalone: true, allowBrowser: false } as const;
const EXPORTED_ON = parseLocalDate('2026-12-02');
const NOW = new Date('2026-12-02T15:00:00Z');

let key: CryptoKey;
let meta: VaultMetaV2;
beforeAll(async () => {
  const memory = new MemoryAdapter();
  key = await createVault(memory, PASSPHRASE, ALLOWED);
  const created = await memory.getMeta();
  if (created?.cryptoVersion !== 2) throw new Error('falta la meta v2');
  meta = created;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const cashId = DEFAULT_ACCOUNTS[0]?.id ?? '';
const groceriesId = DEFAULT_CATEGORIES[0]?.id ?? '';
const expense: TransactionInput = {
  date: '2026-11-28',
  amountMinor: 987650,
  currency: 'ARS',
  categoryId: groceriesId,
  source: { kind: 'account', accountId: cashId },
  note: 'Compra inventada con ñ 🧾',
};

/** Una bóveda en memoria con datos, y su backup sellado como texto. */
async function backupText(): Promise<{ text: string; original: VaultSnapshot }> {
  const memory = new MemoryAdapter();
  await memory.initMeta(meta);
  const store = new VaultStore(memory, key);
  await store.load();
  const card = await store.createCard({ name: 'Tarjeta inventada', closingDay: 25, dueDay: 5 });
  await store.createTransaction(expense);
  await store.createTransaction({
    ...expense,
    currency: 'USD',
    amountMinor: 2999,
    source: { kind: 'card', cardId: card.id, installments: 1 },
    note: 'Suscripción inventada',
  });
  await store.createRule(
    {
      template: {
        amountMinor: 35000000,
        currency: 'ARS',
        categoryId: groceriesId,
        note: 'Alquiler inventado',
        source: { kind: 'account', accountId: cashId },
      },
      frequency: 'monthly',
      day: 10,
      startDate: '2026-11-01',
    },
    NOW,
  );
  const file = await sealBackup(await store.exportData(), key, meta, EXPORTED_ON);
  return { text: await file.text(), original: store.getSnapshot() };
}

/** Un payload armado a mano, en un sobre formato 2 con la DEK del test. */
async function sealHand(dataVersion: number, collections: Record<string, unknown>): Promise<string> {
  const payload = {
    kind: 'billetera-backup-payload',
    dataVersion,
    exportedOn: '2026-12-02',
    collections: {
      settings: [{ id: SETTINGS_ID, dataVersion }],
      accounts: DEFAULT_ACCOUNTS,
      categories: DEFAULT_CATEGORIES,
      ...collections,
    },
    pad: '',
  };
  return serializeEnvelope({
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: meta.kdf.iterations, salt: meta.salt },
    wrappedDek: meta.wrappedDek,
    verifier: meta.verifier,
    payload: await encrypt(key, payload, backupAad(2)),
  });
}

function sorted(snapshot: VaultSnapshot): VaultSnapshot {
  const sort = <T extends { readonly id: string }>(items: readonly T[]): T[] =>
    [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    ...snapshot,
    accounts: sort(snapshot.accounts),
    categories: sort(snapshot.categories),
    cards: sort(snapshot.cards),
    transactions: sort(snapshot.transactions),
    cardPayments: sort(snapshot.cardPayments),
    importRows: sort(snapshot.importRows),
    recurringRules: sort(snapshot.recurringRules),
  };
}

describe('modo consulta (F8b)', () => {
  it('la consulta muestra exactamente lo del backup, con su fecha', async () => {
    const { text, original } = await backupText();
    const viewer = await openViewer(await stageBackupWithKey(text, key));
    expect(viewer.exportedOn).toBe(EXPORTED_ON);
    expect(sorted(viewer.store.getSnapshot())).toStrictEqual(sorted(original));
  });

  it('ningún camino de la consulta abre IndexedDB', async () => {
    const { text } = await backupText();
    const before = await indexedDB.databases();
    const open = vi.spyOn(indexedDB, 'open');
    const viewer = await openViewer(await stageBackupWithKey(text, key));
    await viewer.store.exportData();
    await expect(viewer.store.createTransaction(expense)).rejects.toBeInstanceOf(ReadOnlyVaultError);
    expect(open).not.toHaveBeenCalled();
    expect(await indexedDB.databases()).toStrictEqual(before);
  });

  it('el store de la consulta rechaza toda escritura', async () => {
    const { text } = await backupText();
    const { store } = await openViewer(await stageBackupWithKey(text, key));
    const before = store.getSnapshot();
    const tx = before.transactions[0];
    if (tx === undefined) throw new Error('falta un movimiento');
    await expect(store.deleteTransaction(tx.id)).rejects.toBeInstanceOf(ReadOnlyVaultError);
    await expect(store.markBackup(NOW)).rejects.toBeInstanceOf(ReadOnlyVaultError);
    expect(store.getSnapshot()).toBe(before);
  });

  it('un backup de una versión más nueva que la app no se abre (contra DATA_VERSION, no un número fijo)', async () => {
    const text = await sealHand(DATA_VERSION + 1, {
      cards: [],
      transactions: [],
      cardPayments: [],
      importRows: [],
      recurringRules: [],
    });
    await expect(stageBackupWithKey(text, key)).rejects.toBeInstanceOf(UnsupportedDataVersionError);
  });

  it('un backup v5 (sin recurringRules) se ve con la lista vacía y en la versión actual', async () => {
    const text = await sealHand(5, { cards: [], transactions: [], cardPayments: [], importRows: [] });
    const { store } = await openViewer(await stageBackupWithKey(text, key));
    expect(store.getSnapshot().recurringRules).toStrictEqual([]);
    expect((await store.exportData()).settings.dataVersion).toBe(DATA_VERSION);
  });
});
