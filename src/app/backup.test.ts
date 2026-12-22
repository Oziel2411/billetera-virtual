import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_COLLECTIONS,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BackupFormatError,
  BackupSelfCheckError,
  CorruptBackupError,
  MAX_BACKUP_BYTES,
  PAD_BLOCK_BYTES,
  UnsupportedBackupFormatError,
  backupAad,
  base64ToBytes,
  bytesToBase64,
  parseEnvelope,
  serializeEnvelope,
} from '../backup';
import type { Bytes } from '../crypto';
import { createVerifier, decrypt, deriveKey, encrypt, generateSalt } from '../crypto';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  InvalidEntityError,
  SETTINGS_ID,
  isRecord,
  monthOf,
  parseLocalDate,
  readString,
} from '../domain';
import type { LocalDate, TransactionInput } from '../domain';
import { DexieAdapter, EncryptedRepo, MemoryAdapter, VaultExistsError } from '../storage';
import type { StorageAdapter, VaultMetaV2 } from '../storage';
import {
  backupReminder,
  restoredBackupDate,
  sealBackup,
  stageBackup,
  stageBackupWithKey,
  verifySealed,
} from './backup';
import type { BackupSource, StagedBackup } from './backup';
import { InstallGuardError, InvalidVaultError, UnsupportedDataVersionError, WrongPassphraseError } from './errors';
import { createVault, restoreVault, unlockVault } from './vault';
import { DATA_VERSION, VaultStore } from './vault-store';
import type { VaultSnapshot } from './vault-store';

const PASSPHRASE = 'una frase larga para las pruebas';
const ALLOWED = { standalone: true, allowBrowser: false } as const;
const TODAY = parseLocalDate('2026-12-02');

// La bóveda (v2) se crea una sola vez: solo unos pocos tests pagan PBKDF2. `key` es la DEK.
let key: CryptoKey;
let meta: VaultMetaV2;
beforeAll(async () => {
  const memory = new MemoryAdapter();
  key = await createVault(memory, PASSPHRASE, ALLOWED);
  const created = await memory.getMeta();
  if (created?.cryptoVersion !== 2) throw new Error('falta la meta v2');
  meta = created;
});

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function freshDb(): { adapter: DexieAdapter; name: string } {
  const name = `backup-test-${String(Date.now())}-${String(counter++)}`;
  const entry = { adapter: new DexieAdapter(name), name };
  opened.push(entry);
  return entry;
}
function reopen(name: string): DexieAdapter {
  const adapter = new DexieAdapter(name);
  opened.push({ adapter, name });
  return adapter;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { adapter, name } of opened.splice(0)) {
    adapter.close();
    await Dexie.delete(name);
  }
});

const cashId = DEFAULT_ACCOUNTS[0]?.id ?? '';
const groceriesId = DEFAULT_CATEGORIES[0]?.id ?? '';
const baseInput: TransactionInput = {
  date: '2026-11-30',
  amountMinor: 123456,
  currency: 'ARS',
  categoryId: groceriesId,
  source: { kind: 'account', accountId: cashId },
  note: 'Supermercado Día',
};

/** Una bóveda con la meta del test, cargada y sembrada. */
async function openVault(): Promise<{ adapter: DexieAdapter; name: string; store: VaultStore }> {
  const { adapter, name } = freshDb();
  await adapter.initMeta(meta);
  const store = new VaultStore(adapter, key);
  await store.load();
  return { adapter, name, store };
}

/** Un dispositivo con una bóveda y datos: el destino de cada intento fallido. */
async function deviceWithData(): Promise<{ adapter: DexieAdapter; name: string }> {
  const { adapter, name, store } = await openVault();
  await store.createTransaction({ ...baseInput, note: 'dato del destino' });
  return { adapter, name };
}

/** La meta y todos los registros, leídos en crudo de IndexedDB. */
async function rawState(name: string): Promise<{ meta: unknown[]; records: unknown[] }> {
  const raw = new Dexie(name);
  await raw.open();
  try {
    const records = await raw.table<Record<string, unknown>>('records').toArray();
    const keyOf = (row: Record<string, unknown>): string => JSON.stringify([row['store'], row['id']]);
    return {
      meta: await raw.table('meta').toArray(),
      records: records.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1)),
    };
  } finally {
    raw.close();
  }
}

async function exportText(store: VaultStore, today: LocalDate = TODAY): Promise<string> {
  const file = await sealBackup(await store.exportData(), key, meta, today);
  return file.text();
}

/** Valida y restaura (con reemplazo): lo único que puede frenar la escritura es la validación. */
async function attempt(text: string, dest: StorageAdapter): Promise<StagedBackup> {
  const staged = await stageBackupWithKey(text, key);
  await restoreVault(dest, staged, ALLOWED, { replaceExisting: true });
  return staged;
}

/** Espera el error y comprueba que el destino quedó idéntico. */
async function expectRejectedAndUntouched(
  run: (dest: StorageAdapter) => Promise<unknown>,
  errorClass: abstract new (...args: never[]) => Error,
): Promise<unknown> {
  const dest = await deviceWithData();
  const before = await rawState(dest.name);
  const error = await run(dest.adapter).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(errorClass);
  expect(await rawState(dest.name)).toStrictEqual(before);
  return error;
}

function sortSnapshot(snapshot: VaultSnapshot): VaultSnapshot {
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
    goals: sort(snapshot.goals),
    budgets: sort(snapshot.budgets),
  };
}

/** Repo sin validación de forma, para escribir registros con claves desconocidas. */
function anyRepo(adapter: StorageAdapter, store: string): EncryptedRepo<Record<string, unknown> & { id: string }> {
  return new EncryptedRepo(adapter, key, store, (v: unknown) => {
    if (!isRecord(v)) throw new InvalidEntityError(store, 'root');
    return { ...v, id: readString(v, store, 'id') };
  });
}

/** Copia sin una clave (para armar casos con una clave de menos). */
function omit(value: object, name: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== name));
}

type Section = 'kdf' | 'wrappedDek' | 'verifier' | 'payload';

/** Cambia un campo base64 del sobre, como lo haría alguien con el archivo en la mano. */
function tamper(text: string, section: Section, field: string, change: (bytes: Bytes) => Bytes): string {
  const envelope: unknown = JSON.parse(text);
  if (!isRecord(envelope)) throw new Error('sobre inválido');
  const part = envelope[section];
  if (!isRecord(part)) throw new Error('sección inválida');
  const value = part[field];
  if (typeof value !== 'string') throw new Error('campo inválido');
  part[field] = bytesToBase64(change(base64ToBytes(value)));
  return JSON.stringify(envelope);
}

const flip =
  (index: number) =>
  (bytes: Bytes): Bytes => {
    const copy = new Uint8Array(bytes);
    copy[index] = (copy[index] ?? 0) ^ 0x01;
    return copy;
  };

function envelopeOf(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error('sobre inválido');
  return value;
}

function sealedField(text: string, section: Section, field: string): string {
  const part = envelopeOf(text)[section];
  if (!isRecord(part) || typeof part[field] !== 'string') throw new Error('campo inválido');
  return part[field];
}

/** Un payload armado a mano (versiones viejas de los datos), en un sobre formato 2 con la DEK del test. */
async function sealHand(payload: unknown): Promise<string> {
  return serializeEnvelope({
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: meta.kdf.iterations, salt: meta.salt },
    wrappedDek: meta.wrappedDek,
    verifier: meta.verifier,
    payload: await encrypt(key, payload, backupAad(2)),
  });
}

/** Restaura en una base nueva y la abre con un `VaultStore` nuevo, como el desbloqueo. */
async function restoreFresh(staged: StagedBackup): Promise<{ store: VaultStore; adapter: DexieAdapter }> {
  const { adapter, name } = freshDb();
  await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
  const store = new VaultStore(reopen(name), key);
  await store.load();
  return { store, adapter };
}

describe('ida y vuelta completa', () => {
  it('exportar, stageBackup con la frase, restaurar en otra base y cargar: todo igual', async () => {
    const { adapter, name, store } = await openVault();
    const account = await store.createAccount({ name: 'Ahorros dólares', type: 'bank', currency: 'USD' });
    const category = await store.createCategory({ name: 'Mascotas', icon: '🐶', kind: 'expense' });
    const card = await store.createCard({ name: 'Visa Prueba', closingDay: 28, dueDay: 8 });
    await store.setStatementDates(card.id, monthOf(parseLocalDate('2026-12-01')), '2027-01-02', '2027-01-12');
    const withExtras = await store.createTransaction({ ...baseInput, note: 'Ñoquis del 29 🥟' });
    await store.createTransaction({
      ...baseInput,
      categoryId: category.id,
      source: { kind: 'card', cardId: card.id, installments: 1 },
    });
    await store.createTransaction({
      ...baseInput,
      currency: 'USD',
      amountMinor: 30_000,
      source: { kind: 'card', cardId: card.id, installments: 3 },
    });
    await store.createTransaction({
      ...baseInput,
      currency: 'USD',
      amountMinor: 999,
      source: { kind: 'account', accountId: account.id },
    });
    await store.createPayment({ cardId: card.id, statement: '2026-12', date: '2027-01-05', debtCurrency: 'ARS', appliedMinor: 50_000 });
    await store.createPayment({
      cardId: card.id,
      statement: '2026-12',
      date: '2027-01-06',
      debtCurrency: 'USD',
      appliedMinor: 10_000,
      conversion: { paidArsMinor: 12_345_000, rateMinor: 123_450, dollarType: 'mep' },
    });
    const ruleNow = new Date('2026-12-02T15:00:00Z');
    const rule = await store.createRule(
      {
        template: {
          amountMinor: 35_000_000,
          currency: 'ARS',
          categoryId: groceriesId,
          note: 'Alquiler inventado',
          source: { kind: 'account', accountId: cashId },
        },
        frequency: 'monthly',
        day: 31,
        startDate: '2026-11-01',
      },
      ruleNow,
    );
    await store.confirmOccurrence(rule.id, '2026-11', { amountMinor: 36_000_000, date: '2026-11-30', note: 'Alquiler inventado' }, ruleNow);
    const goal = await store.createGoal(
      { name: 'Viaje inventado', currency: 'USD', targetMinor: 100_000, deadline: '2027-06' },
      20_000,
      ruleNow,
    );
    await store.addGoalMovement(goal.id, { kind: 'deposit', amountMinor: 10_000, date: '2026-12-01', note: 'aguinaldo' }, ruleNow);
    await store.addGoalMovement(goal.id, { kind: 'withdrawal', amountMinor: 5_000, date: '2026-12-02', note: '' }, ruleNow);
    const budget = await store.createBudget({ scope: { kind: 'category', categoryId: groceriesId }, currency: 'ARS', amountMinor: 40_000_000 }, ruleNow);
    await store.setBudgetAmount(budget.id, 45_000_000, new Date('2027-01-05T15:00:00Z'));
    await store.createBudget({ scope: { kind: 'total' }, currency: 'USD', amountMinor: 50_000 }, ruleNow);
    await store.markBackup(new Date('2026-11-20T15:00:00Z'));

    // Claves desconocidas en la raíz de un movimiento, dentro de su `source` y en `settings`.
    await anyRepo(adapter, 'transactions').put({
      ...withExtras,
      futuroRaiz: { a: 1 },
      source: { ...withExtras.source, futuroSource: 'x' },
    });
    const settingsRepo = anyRepo(adapter, 'settings');
    const settings = await settingsRepo.get(SETTINGS_ID);
    if (settings === undefined) throw new Error('falta settings');
    await settingsRepo.put({ ...settings, futuroSettings: true });
    const original = new VaultStore(reopen(name), key);
    await original.load();
    const originalData = await original.exportData();
    expect(originalData.settings).toMatchObject({ futuroSettings: true, lastBackupOn: '2026-11-20' });

    const file = await sealBackup(originalData, key, meta, TODAY);
    expect(file.name).toBe('billetera-backup-2026-12-02.json');
    expect(file.type).toBe('application/json');

    const staged = await stageBackup(file, PASSPHRASE);
    expect(staged.summary).toStrictEqual({
      exportedOn: '2026-12-02',
      dataVersion: DATA_VERSION,
      counts: { accounts: 4, categories: 16, cards: 1, transactions: 5 },
      lastTransactionOn: '2026-11-30',
    });

    const dest = freshDb();
    await restoreVault(dest.adapter, staged, ALLOWED, { replaceExisting: false });

    const unlocked = await unlockVault(dest.adapter, PASSPHRASE);
    const restored = new VaultStore(reopen(dest.name), unlocked);
    await restored.load();
    expect(sortSnapshot(restored.getSnapshot())).toStrictEqual(sortSnapshot(original.getSnapshot()));
    expect((await restored.exportData()).settings).toStrictEqual(originalData.settings);
    const tx = restored.getSnapshot().transactions.find((t) => t.id === withExtras.id);
    expect(tx).toMatchObject({ note: 'Ñoquis del 29 🥟', futuroRaiz: { a: 1 }, source: { futuroSource: 'x' } });
    expect(restored.getSnapshot().lastBackupOn).toBe('2026-11-20');
    expect(restored.getSnapshot().cardPayments).toHaveLength(2);
    expect(restored.getSnapshot().recurringRules).toMatchObject([
      { id: rule.id, nextPeriod: '2026-12', template: { amountMinor: 36_000_000 } },
    ]);
    expect(restored.getSnapshot().transactions.filter((t) => t.recurringRuleId === rule.id)).toHaveLength(1);
    expect(restored.getSnapshot().goals).toStrictEqual(original.getSnapshot().goals);
    expect(sortSnapshot(restored.getSnapshot()).budgets).toStrictEqual(sortSnapshot(original.getSnapshot()).budgets);
    expect(restored.getSnapshot().budgets.find((b) => b.id === budget.id)?.limits).toStrictEqual([
      { from: '2026-12', amountMinor: 40_000_000 },
      { from: '2027-01', amountMinor: 45_000_000 },
    ]);
    expect(restored.getSnapshot().goals[0]?.movements.map((m) => m.kind)).toStrictEqual(['deposit', 'deposit', 'withdrawal']);
    expect(restored.getSnapshot().cardPayments.find((p) => p.conversion !== undefined)?.conversion).toStrictEqual({
      paidArsMinor: 12_345_000,
      rateMinor: 123_450,
      dollarType: 'mep',
    });

    await expect(unlockVault(dest.adapter, 'otra frase totalmente distinta')).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
  });

  it('todas las colecciones del store están en el backup (una nueva tiene que sumarse a BACKUP_COLLECTIONS)', async () => {
    const { store } = await openVault();
    const preferences = ['lastBackupOn', 'dueNoticeDays']; // viven en `settings`
    const fromSnapshot = Object.keys(store.getSnapshot()).filter((name) => !preferences.includes(name));
    const expected = [...BACKUP_COLLECTIONS].sort();
    expect(['settings', ...fromSnapshot].sort()).toStrictEqual(expected);
    expect(Object.keys(await store.exportData()).sort()).toStrictEqual(expected);
    const payloadKeys = (await attempt(await exportText(store), freshDb().adapter)).records.map((r) => r.store);
    const allowed = new Set<string>(BACKUP_COLLECTIONS);
    expect(payloadKeys.every((name) => allowed.has(name))).toBe(true);
  });
});

describe('fallas: el destino queda idéntico', () => {
  it('frase incorrecta → WrongPassphraseError', async () => {
    const { store } = await openVault();
    const file = await sealBackup(await store.exportData(), key, meta, TODAY);
    await expectRejectedAndUntouched(async (dest) => {
      const staged = await stageBackup(file, 'otra frase totalmente distinta');
      await restoreVault(dest, staged, ALLOWED, { replaceExisting: true });
    }, WrongPassphraseError);
  });

  it('1 byte del ciphertext o del iv del payload, o el ciphertext truncado → CorruptBackupError', async () => {
    const { store } = await openVault();
    await store.createTransaction(baseInput);
    const text = await exportText(store);
    const cases = [
      tamper(text, 'payload', 'ciphertext', flip(0)),
      tamper(text, 'payload', 'ciphertext', flip(5000)),
      tamper(text, 'payload', 'iv', flip(3)),
      tamper(text, 'payload', 'ciphertext', (bytes) => bytes.slice(0, -16)),
    ];
    for (const changed of cases) {
      await expectRejectedAndUntouched((dest) => attempt(changed, dest), CorruptBackupError);
    }
  });

  it('1 byte del verificador → WrongPassphraseError', async () => {
    const { store } = await openVault();
    const text = await exportText(store);
    await expectRejectedAndUntouched(
      (dest) => attempt(tamper(text, 'verifier', 'ciphertext', flip(2)), dest),
      WrongPassphraseError,
    );
  });

  it('formatVersion 3 → UnsupportedBackupFormatError, sin descifrar', async () => {
    const { store } = await openVault();
    const envelope = envelopeOf(await exportText(store));
    const changed = JSON.stringify({ ...envelope, formatVersion: 3 });
    let decrypts = -1;
    await expectRejectedAndUntouched(async (dest) => {
      // El espía va recién acá: preparar el destino sí descifra.
      const spy = vi.spyOn(crypto.subtle, 'decrypt');
      try {
        return await attempt(changed, dest);
      } finally {
        decrypts = spy.mock.calls.length;
        spy.mockRestore();
      }
    }, UnsupportedBackupFormatError);
    expect(decrypts).toBe(0);
  });

  it('salt cambiado (con la frase) → WrongPassphraseError', async () => {
    const { store } = await openVault();
    const changed = tamper(await exportText(store), 'kdf', 'salt', flip(0));
    const file = new File([changed], 'billetera-backup-2026-12-02.json', { type: 'application/json' });
    await expectRejectedAndUntouched(async (dest) => {
      const staged = await stageBackup(file, PASSPHRASE);
      await restoreVault(dest, staged, ALLOWED, { replaceExisting: true });
    }, WrongPassphraseError);
  });

  it('un archivo de más de 32 MiB → too-large, sin leerlo', async () => {
    const text = vi.fn(() => Promise.resolve('{}'));
    const source: BackupSource = { size: MAX_BACKUP_BYTES + 1, text };
    const error = await expectRejectedAndUntouched(async (dest) => {
      const staged = await stageBackup(source, PASSPHRASE);
      await restoreVault(dest, staged, ALLOWED, { replaceExisting: true });
    }, BackupFormatError);
    expect(error).toMatchObject({ reason: 'too-large' });
    expect(text).not.toHaveBeenCalled();
  });

  it('el payload de otro backup de la misma bóveda se acepta (caso documentado)', async () => {
    const { store } = await openVault();
    const first = await exportText(store);
    await store.createTransaction(baseInput);
    const second = await exportText(store, parseLocalDate('2026-12-03'));
    const mixed = JSON.stringify({ ...envelopeOf(first), payload: envelopeOf(second)['payload'] });
    const staged = await stageBackupWithKey(mixed, key);
    expect(staged.summary.counts.transactions).toBe(1);
    expect(staged.summary.exportedOn).toBe('2026-12-03');
  });
});

describe('versiones de datos (payloads armados a mano)', () => {
  const cardId = '55555555-5555-4555-8555-555555555555';
  const txId = '66666666-6666-4666-8666-666666666666';
  const card = { id: cardId, name: 'Tarjeta vieja', closingDay: 28, dueDay: 8, archived: false, overrides: [] };
  const f3Tx = {
    id: txId,
    date: '2026-11-30',
    amountMinor: 5000,
    currency: 'ARS',
    categoryId: groceriesId,
    note: 'Forma de F3',
    source: { kind: 'account', accountId: cashId },
  };

  const handRule = {
    id: '99999999-9999-4999-8999-999999999999',
    template: {
      amountMinor: 35000000,
      currency: 'ARS',
      categoryId: groceriesId,
      note: 'Regla inventada',
      source: { kind: 'account', accountId: cashId },
    },
    frequency: 'monthly',
    day: 31,
    startDate: '2026-11-01',
    nextPeriod: '2026-12',
    paused: false,
  };

  const handGoal = {
    id: '99999999-0000-4000-8000-000000000001',
    name: 'Objetivo inventado',
    currency: 'ARS',
    targetMinor: 100_000_000,
    deadline: '2027-06',
    archived: false,
    movements: [{ id: '99999999-0000-4000-8000-000000000002', kind: 'deposit', date: '2026-11-30', amountMinor: 10_000_000, note: '' }],
  };

  function handPayload(dataVersion: number, collections: Record<string, unknown>): unknown {
    return {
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
  }

  it('v1: sin cards y con movimientos de F3 → se acepta, queda en la versión actual y con cards: []', async () => {
    const staged = await stageBackupWithKey(await sealHand(handPayload(1, { transactions: [f3Tx] })), key);
    expect(staged.summary.dataVersion).toBe(1);
    expect((await staged.store.exportData()).settings.dataVersion).toBe(DATA_VERSION);
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().cards).toStrictEqual([]);
    expect(store.getSnapshot().transactions).toStrictEqual([f3Tx]);
    expect((await store.exportData()).settings.dataVersion).toBe(DATA_VERSION);
  });

  it('v2: compras con tarjeta sin installments → después de restaurar, installments: 1', async () => {
    const tx = { ...f3Tx, source: { kind: 'card', cardId } };
    const staged = await stageBackupWithKey(await sealHand(handPayload(2, { cards: [card], transactions: [tx] })), key);
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().transactions[0]?.source).toStrictEqual({ kind: 'card', cardId, installments: 1 });
    expect(store.getSnapshot().cards).toStrictEqual([card]);
  });

  it('v3: con installments: 3', async () => {
    const tx = { ...f3Tx, source: { kind: 'card', cardId, installments: 3 } };
    const staged = await stageBackupWithKey(await sealHand(handPayload(3, { cards: [card], transactions: [tx] })), key);
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().transactions[0]?.source).toStrictEqual({ kind: 'card', cardId, installments: 3 });
  });

  it('una tarjeta sin overrides → CorruptBackupError (parseCard lo exige)', async () => {
    const withoutOverrides = omit(card, 'overrides');
    const text = await sealHand(handPayload(3, { cards: [withoutOverrides], transactions: [] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v3 armado a mano, sin cardPayments → se acepta, queda en la versión actual con cardPayments e importRows vacíos', async () => {
    const tx = { ...f3Tx, source: { kind: 'card', cardId, installments: 3 } };
    const staged = await stageBackupWithKey(await sealHand(handPayload(3, { cards: [card], transactions: [tx] })), key);
    expect(staged.summary.dataVersion).toBe(3);
    expect(staged.store.getSnapshot().cardPayments).toStrictEqual([]);
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().cardPayments).toStrictEqual([]);
    expect(store.getSnapshot().cards).toStrictEqual([card]);
    const exported = await store.exportData();
    expect(exported.settings.dataVersion).toBe(DATA_VERSION);
    expect(exported.cardPayments).toStrictEqual([]);
    expect(exported.importRows).toStrictEqual([]);
  });

  it('un payload v3 con pagos de resumen → CorruptBackupError (la colección empieza en v4)', async () => {
    const payment = { id: '77777777-7777-4777-8777-777777777777', cardId, statement: '2026-12', date: '2027-01-05', debtCurrency: 'ARS', appliedMinor: 100 };
    const text = await sealHand(handPayload(3, { cards: [card], transactions: [], cardPayments: [payment] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('un payload v4 sin cardPayments → CorruptBackupError (es obligatoria desde la v4)', async () => {
    const text = await sealHand(handPayload(4, { cards: [], transactions: [] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v4 armado a mano, con un pago y sin importRows (F9) → se acepta y queda en la versión actual con importRows: []', async () => {
    const payment = { id: '77777777-7777-4777-8777-777777777777', cardId, statement: '2026-12', date: '2027-01-05', debtCurrency: 'ARS', appliedMinor: 100 };
    const staged = await stageBackupWithKey(
      await sealHand(handPayload(4, { cards: [card], transactions: [], cardPayments: [payment] })),
      key,
    );
    expect(staged.summary.dataVersion).toBe(4);
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().importRows).toStrictEqual([]);
    expect(store.getSnapshot().cardPayments).toStrictEqual([payment]);
    expect((await store.exportData()).settings.dataVersion).toBe(DATA_VERSION);
  });

  it('un payload v4 con filas importadas → CorruptBackupError (la colección empieza en v5)', async () => {
    const mark = { id: '88888888-8888-4888-8888-888888888888', provider: 'mercadopago', key: 'k', decision: 'ignored' };
    const text = await sealHand(handPayload(4, { cards: [], transactions: [], cardPayments: [], importRows: [mark] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('un payload v5 sin importRows → CorruptBackupError (es obligatoria desde la v5)', async () => {
    const text = await sealHand(handPayload(5, { cards: [], transactions: [], cardPayments: [] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v5 armado a mano, con una fila importada y sin recurringRules (F5) → queda en la versión actual con recurringRules: []', async () => {
    const mark = { id: '88888888-8888-4888-8888-888888888888', provider: 'mercadopago', key: 'k', decision: 'ignored' };
    const staged = await stageBackupWithKey(
      await sealHand(handPayload(5, { cards: [], transactions: [], cardPayments: [], importRows: [mark] })),
      key,
    );
    expect(staged.summary.dataVersion).toBe(5);
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().recurringRules).toStrictEqual([]);
    expect(store.getSnapshot().importRows).toStrictEqual([mark]);
    expect((await store.exportData()).settings.dataVersion).toBe(DATA_VERSION);
  });

  it('un payload v5 con reglas recurrentes → CorruptBackupError (la colección empieza en v6)', async () => {
    const text = await sealHand(
      handPayload(5, { cards: [], transactions: [], cardPayments: [], importRows: [], recurringRules: [handRule] }),
    );
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('un payload v6 sin recurringRules → CorruptBackupError (es obligatoria desde la v6)', async () => {
    const text = await sealHand(handPayload(6, { cards: [], transactions: [], cardPayments: [], importRows: [] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v6 armado a mano, con una regla → se restaura igual', async () => {
    const staged = await stageBackupWithKey(
      await sealHand(handPayload(6, { cards: [], transactions: [], cardPayments: [], importRows: [], recurringRules: [handRule] })),
      key,
    );
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().recurringRules).toStrictEqual([handRule]);
  });

  it('un payload v6 con objetivos → CorruptBackupError (la colección empieza en v7)', async () => {
    const text = await sealHand(
      handPayload(6, { cards: [], transactions: [], cardPayments: [], importRows: [], recurringRules: [], goals: [handGoal] }),
    );
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('un payload v7 sin goals → CorruptBackupError (es obligatoria desde la v7)', async () => {
    const text = await sealHand(
      handPayload(7, { cards: [], transactions: [], cardPayments: [], importRows: [], recurringRules: [] }),
    );
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v7 armado a mano, con un objetivo → se restaura igual', async () => {
    const staged = await stageBackupWithKey(
      await sealHand(
        handPayload(7, { cards: [], transactions: [], cardPayments: [], importRows: [], recurringRules: [], goals: [handGoal] }),
      ),
      key,
    );
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().goals).toStrictEqual([handGoal]);
  });

  const galiciaMark = {
    id: '99999999-0000-4000-8000-000000000003',
    provider: 'galicia-visa',
    key: 'galicia-visa|9999|2026-11-03|SUPERMERCADO EJEMPLO|1|1|012345|ARS|3333333|1',
    decision: 'ignored',
  };

  it('un payload v7 con una marca de un resumen de tarjeta → CorruptBackupError (empieza en la v8)', async () => {
    const text = await sealHand(
      handPayload(7, { cards: [], transactions: [], cardPayments: [], importRows: [galiciaMark], recurringRules: [], goals: [] }),
    );
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v8 armado a mano, con una marca de un resumen de tarjeta → se restaura igual', async () => {
    const staged = await stageBackupWithKey(
      await sealHand(
        handPayload(8, { cards: [], transactions: [], cardPayments: [], importRows: [galiciaMark], recurringRules: [], goals: [] }),
      ),
      key,
    );
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().importRows).toStrictEqual([galiciaMark]);
  });

  const cardWithMinimum = {
    ...card,
    overrides: [{ period: '2026-11', closing: '2026-11-26', due: '2026-12-04', minimumPaymentMinor: 1_234_500 }],
  };

  it('un payload v8 con un pago mínimo → CorruptBackupError (empieza en la v9)', async () => {
    const text = await sealHand(
      handPayload(8, { cards: [cardWithMinimum], transactions: [], cardPayments: [], importRows: [], recurringRules: [], goals: [] }),
    );
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v9 armado a mano, con un pago mínimo → se restaura igual', async () => {
    const staged = await stageBackupWithKey(
      await sealHand(
        handPayload(9, { cards: [cardWithMinimum], transactions: [], cardPayments: [], importRows: [], recurringRules: [], goals: [] }),
      ),
      key,
    );
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().cards).toStrictEqual([cardWithMinimum]);
  });

  it('un pago mínimo negativo o con decimales → CorruptBackupError', async () => {
    for (const bad of [-1, 1.5]) {
      const broken = { ...card, overrides: [{ period: '2026-11', closing: '2026-11-26', due: '2026-12-04', minimumPaymentMinor: bad }] };
      const text = await sealHand(
        handPayload(9, { cards: [broken], transactions: [], cardPayments: [], importRows: [], recurringRules: [], goals: [] }),
      );
      await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
    }
  });

  const handBudget = {
    id: '99999999-0000-4000-8000-000000000901',
    scope: { kind: 'category', categoryId: DEFAULT_CATEGORIES[0]?.id ?? '' },
    currency: 'ARS',
    limits: [
      { from: '2026-11', amountMinor: 40_000_000 },
      { from: '2026-12', amountMinor: 45_000_000 },
    ],
  };
  const v9Base = { cards: [], transactions: [], cardPayments: [], importRows: [], recurringRules: [], goals: [] };

  it('un payload v9 con presupuestos → CorruptBackupError (la colección empieza en la v10)', async () => {
    const text = await sealHand(handPayload(9, { ...v9Base, budgets: [handBudget] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('un payload v10 sin budgets → CorruptBackupError (es obligatoria desde la v10)', async () => {
    const text = await sealHand(handPayload(10, v9Base));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v10 armado a mano, con un presupuesto → se restaura igual', async () => {
    const staged = await stageBackupWithKey(await sealHand(handPayload(10, { ...v9Base, budgets: [handBudget] })), key);
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().budgets).toStrictEqual([handBudget]);
  });

  // F11: un crédito de 2 cuotas, una pagada con un gasto y otra sin movimiento. Datos inventados.
  const handCreditId = '99999999-0000-4000-8000-000000000911';
  const handCreditTx = {
    id: '99999999-0000-4000-8000-000000000912',
    date: '2027-01-15',
    amountMinor: 300_000,
    currency: 'ARS',
    categoryId: DEFAULT_CATEGORIES[0]?.id ?? '',
    note: 'Cuota 1 de 2 · Ejemplo',
    source: { kind: 'account', accountId: DEFAULT_ACCOUNTS[1]?.id ?? '' },
    creditId: handCreditId,
    creditInstallment: 1,
  };
  const handCredit = {
    id: handCreditId,
    provider: 'Mercado Crédito',
    description: 'Ejemplo',
    categoryId: DEFAULT_CATEGORIES[0]?.id ?? '',
    currency: 'ARS',
    purchaseDate: '2026-12-15',
    installments: [
      { number: 1, due: '2027-01-15', amountMinor: 300_000, payment: { kind: 'transaction', date: '2027-01-15', transactionId: handCreditTx.id } },
      { number: 2, due: '2027-02-15', amountMinor: 300_000, payment: { kind: 'none', date: '2027-02-15' } },
    ],
  };
  const v10Base = { ...v9Base, budgets: [] };

  it('un payload v10 con créditos → CorruptBackupError (la colección empieza en la v11)', async () => {
    const text = await sealHand(handPayload(10, { ...v10Base, credits: [handCredit] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('un payload v11 sin credits → CorruptBackupError (es obligatoria desde la v11)', async () => {
    const text = await sealHand(handPayload(11, v10Base));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('v11 armado a mano, con un crédito con dos cuotas pagadas → se restaura igual', async () => {
    const staged = await stageBackupWithKey(
      await sealHand(handPayload(11, { ...v10Base, transactions: [handCreditTx], credits: [handCredit] })),
      key,
    );
    const { store } = await restoreFresh(staged);
    expect(store.getSnapshot().credits).toStrictEqual([handCredit]);
    expect(store.getSnapshot().transactions).toStrictEqual([handCreditTx]);
  });

  it('v11 con un enlace roto (el gasto de la cuota no está) → se restaura reparado: la cuota queda sin pagar', async () => {
    const staged = await stageBackupWithKey(await sealHand(handPayload(11, { ...v10Base, credits: [handCredit] })), key);
    const { store } = await restoreFresh(staged);
    const restored = store.getSnapshot().credits[0];
    expect(restored?.installments[0]?.payment).toBeUndefined();
    expect(restored?.installments[1]?.payment).toStrictEqual({ kind: 'none', date: '2027-02-15' });
  });

  it('v12 → UnsupportedDataVersionError', async () => {
    const text = await sealHand(
      handPayload(12, { cards: [], transactions: [], cardPayments: [], importRows: [], recurringRules: [], goals: [], budgets: [], credits: [] }),
    );
    await expectRejectedAndUntouched((dest) => attempt(text, dest), UnsupportedDataVersionError);
  });

  it('una entidad que no pasa su parser (monto 1.5) → CorruptBackupError', async () => {
    const text = await sealHand(handPayload(3, { cards: [], transactions: [{ ...f3Tx, amountMinor: 1.5 }] }));
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
  });

  it('un payload sin settings → CorruptBackupError, sin sembrar nada', async () => {
    const payload = handPayload(3, { cards: [], transactions: [] });
    if (!isRecord(payload) || !isRecord(payload['collections'])) throw new Error('payload inválido');
    const collections = omit(payload['collections'], 'settings');
    const text = await sealHand({ ...payload, collections });
    await expectRejectedAndUntouched((dest) => attempt(text, dest), CorruptBackupError);
    // Tampoco sobre un dispositivo vacío: no queda ni la meta ni registros sembrados.
    const empty = freshDb();
    await expect(attempt(text, empty.adapter)).rejects.toBeInstanceOf(CorruptBackupError);
    expect(await empty.adapter.getMeta()).toBeUndefined();
    expect(await empty.adapter.countRecords()).toBe(0);
  });
});

describe('restoreVault: confirmación y guardia', () => {
  async function stagedBackup(): Promise<StagedBackup> {
    const { store } = await openVault();
    await store.createTransaction({ ...baseInput, note: 'del backup' });
    return stageBackupWithKey(await exportText(store), key);
  }

  it('con meta y sin replaceExisting → VaultExistsError y nada cambia; con replaceExisting, reemplaza', async () => {
    const staged = await stagedBackup();
    await expectRejectedAndUntouched(
      (dest) => restoreVault(dest, staged, ALLOWED, { replaceExisting: false }),
      VaultExistsError,
    );
    const dest = await deviceWithData();
    await restoreVault(dest.adapter, staged, ALLOWED, { replaceExisting: true });
    const store = new VaultStore(reopen(dest.name), key);
    await store.load();
    expect(store.getSnapshot().transactions.map((t) => t.note)).toStrictEqual(['del backup']);
  });

  it('solo con registros huérfanos y sin replaceExisting → VaultExistsError y nada cambia', async () => {
    const staged = await stagedBackup();
    const { adapter, name } = freshDb();
    await adapter.put({ store: 'transactions', id: SETTINGS_ID, iv: new Uint8Array(12), ciphertext: new Uint8Array(20) });
    const before = await rawState(name);
    await expect(restoreVault(adapter, staged, ALLOWED, { replaceExisting: false })).rejects.toBeInstanceOf(
      VaultExistsError,
    );
    expect(await rawState(name)).toStrictEqual(before);
    await restoreVault(adapter, staged, ALLOWED, { replaceExisting: true });
    expect(await adapter.getMeta()).toStrictEqual(staged.meta);
  });

  it('sin standalone ni allowBrowser → InstallGuardError y el dispositivo no cambia', async () => {
    const staged = await stagedBackup();
    const guard = { standalone: false, allowBrowser: false };
    await expectRejectedAndUntouched(
      (dest) => restoreVault(dest, staged, guard, { replaceExisting: true }),
      InstallGuardError,
    );
    const empty = freshDb();
    await expect(restoreVault(empty.adapter, staged, guard, { replaceExisting: false })).rejects.toBeInstanceOf(
      InstallGuardError,
    );
    expect(await empty.adapter.getMeta()).toBeUndefined();
  });
});

describe('el archivo', () => {
  it('no tiene nada en claro: solo las claves del sobre', async () => {
    const { store } = await openVault();
    const card = await store.createCard({ name: 'Naranja Secreta', closingDay: 10, dueDay: 20 });
    await store.createCategory({ name: 'Peluquería canina', icon: '✂️', kind: 'expense' });
    await store.createTransaction({ ...baseInput, note: 'Regalo para la tía', amountMinor: 4815162342 });
    await store.createTransaction({ ...baseInput, source: { kind: 'card', cardId: card.id, installments: 3 } });
    const text = await exportText(store);
    expect(Object.keys(envelopeOf(text)).sort()).toStrictEqual(['format', 'formatVersion', 'kdf', 'payload', 'verifier', 'wrappedDek']);
    const secrets = [
      'Naranja',
      'Peluquería',
      'Supermercado',
      'Efectivo',
      'Mercado Pago',
      'Sueldo',
      'Regalo',
      '4815162342',
      '123456',
      '2026-11-30',
      'settings',
      'accounts',
      'categories',
      'cards',
      'transactions',
      'dataVersion',
      'installments',
    ];
    for (const secret of secrets) expect(text).not.toContain(secret);
  });

  it('relleno: el ciphertext del payload mide un múltiplo de 16 KiB más el tag', async () => {
    const { store } = await openVault();
    for (let i = 0; i < 40; i++) {
      await store.createTransaction({ ...baseInput, note: `Nota ${String(i)} con ñ y 🧉`, amountMinor: 100 + i });
    }
    const ciphertext = base64ToBytes(sealedField(await exportText(store), 'payload', 'ciphertext'));
    expect(ciphertext.length % PAD_BLOCK_BYTES).toBe(16);
  });

  it('dos exportaciones seguidas tienen otro IV y las dos se abren', async () => {
    const { store } = await openVault();
    await store.createTransaction(baseInput);
    const a = await exportText(store);
    const b = await exportText(store);
    expect(sealedField(a, 'payload', 'iv')).not.toBe(sealedField(b, 'payload', 'iv'));
    expect((await stageBackupWithKey(a, key)).summary.counts.transactions).toBe(1);
    expect((await stageBackupWithKey(b, key)).summary.counts.transactions).toBe(1);
  });

  it('exportData respeta la cola: un movimiento lanzado a la vez entra en el backup', async () => {
    const { store } = await openVault();
    const [tx, data] = await Promise.all([store.createTransaction(baseInput), store.exportData()]);
    expect(data.transactions.map((t) => t.id)).toStrictEqual([tx.id]);
    const staged = await stageBackupWithKey(await (await sealBackup(data, key, meta, TODAY)).text(), key);
    expect(staged.store.getSnapshot().transactions.map((t) => t.id)).toStrictEqual([tx.id]);
  });

  it('verifySealed: pasa con los mismos datos y da BackupSelfCheckError con otros', async () => {
    const { store } = await openVault();
    const data = await store.exportData();
    const file = await sealBackup(data, key, meta, TODAY);
    await expect(verifySealed(file, key, data)).resolves.toBeUndefined();

    await store.createTransaction(baseInput);
    await expect(verifySealed(file, key, await store.exportData())).rejects.toBeInstanceOf(BackupSelfCheckError);
    const broken = new File([tamper(await file.text(), 'payload', 'ciphertext', flip(1))], file.name);
    await expect(verifySealed(broken, key, data)).rejects.toBeInstanceOf(BackupSelfCheckError);
  });
});

describe('backupReminder', () => {
  const d = (text: string): LocalDate => parseLocalDate(text);

  it('sin backup → never', () => {
    expect(backupReminder(null, d('2026-12-02'))).toBe('never');
  });

  it('a los 7 días ok, a los 8 due', () => {
    expect(backupReminder(d('2026-12-02'), d('2026-12-02'))).toBe('ok');
    expect(backupReminder(d('2026-12-02'), d('2026-12-09'))).toBe('ok');
    expect(backupReminder(d('2026-12-02'), d('2026-12-10'))).toBe('due');
  });

  it('con cruce de mes y de año', () => {
    expect(backupReminder(d('2026-11-28'), d('2026-12-05'))).toBe('ok');
    expect(backupReminder(d('2026-11-28'), d('2026-12-06'))).toBe('due');
    expect(backupReminder(d('2026-12-28'), d('2027-01-04'))).toBe('ok');
    expect(backupReminder(d('2026-12-28'), d('2027-01-05'))).toBe('due');
  });

  it('el 28/12/2100 (addDays da null) → ok, sin lanzar', () => {
    expect(backupReminder(d('2100-12-28'), d('2100-12-31'))).toBe('ok');
  });
});

describe('restoredBackupDate: la fecha del backup restaurado', () => {
  const d = (text: string): LocalDate => parseLocalDate(text);

  it('sin backup previo, o con uno más viejo, pasa a ser el día del backup', () => {
    expect(restoredBackupDate(null, d('2026-12-02'), d('2026-12-10'))).toBe('2026-12-02');
    expect(restoredBackupDate(d('2026-11-20'), d('2026-12-02'), d('2026-12-10'))).toBe('2026-12-02');
  });

  it('nunca atrasa la fecha: igual o más nueva → no cambia nada', () => {
    expect(restoredBackupDate(d('2026-12-02'), d('2026-12-02'), d('2026-12-10'))).toBeNull();
    expect(restoredBackupDate(d('2026-12-05'), d('2026-12-02'), d('2026-12-10'))).toBeNull();
  });

  it('nunca pasa de hoy (un reloj adelantado al exportar no apaga el aviso)', () => {
    expect(restoredBackupDate(null, d('2027-03-01'), d('2026-12-10'))).toBe('2026-12-10');
    expect(restoredBackupDate(d('2026-12-10'), d('2027-03-01'), d('2026-12-10'))).toBeNull();
  });

  it('después de restaurar un primer backup (sin lastBackupOn), el aviso pasa a la fecha del archivo', async () => {
    const { store } = await openVault();
    await store.createTransaction(baseInput);
    const exportedOn = parseLocalDate('2026-12-02');
    const staged = await stageBackupWithKey(await exportText(store, exportedOn), key);
    const { adapter } = freshDb();
    await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
    const restored = new VaultStore(adapter, key);
    await restored.load();
    expect(restored.getSnapshot().lastBackupOn).toBeNull();
    expect(backupReminder(restored.getSnapshot().lastBackupOn, d('2026-12-03'))).toBe('never');

    const date = restoredBackupDate(restored.getSnapshot().lastBackupOn, staged.summary.exportedOn, d('2026-12-03'));
    if (date === null) throw new Error('tendría que haber fecha');
    await restored.markBackupOn(date);
    expect(backupReminder(restored.getSnapshot().lastBackupOn, d('2026-12-03'))).toBe('ok');
    expect(backupReminder(restored.getSnapshot().lastBackupOn, d('2026-12-10'))).toBe('due');

    // Persiste, y lo restaurado no cambió.
    const reloaded = new VaultStore(adapter, key);
    await reloaded.load();
    expect(reloaded.getSnapshot().lastBackupOn).toBe('2026-12-02');
    expect(sortSnapshot(reloaded.getSnapshot()).transactions).toStrictEqual(
      sortSnapshot(staged.store.getSnapshot()).transactions,
    );
  });
});

describe('R2c: formato 1 y formato 2', () => {
  /** Baja un backup formato 2 a formato 1: la clave de la frase cifra el verificador y el payload. */
  async function asFormat1(text: string): Promise<string> {
    const v2 = parseEnvelope(text);
    if (v2.formatVersion !== 2) throw new Error('se esperaba formato 2');
    const plain = await decrypt(key, v2.payload, backupAad(2));
    const salt = generateSalt();
    const keyV1 = await deriveKey(PASSPHRASE, salt, meta.kdf.iterations);
    return serializeEnvelope({
      format: BACKUP_FORMAT,
      formatVersion: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: meta.kdf.iterations, salt },
      verifier: await createVerifier(keyV1, 1),
      payload: await encrypt(keyV1, plain, backupAad(1)),
    });
  }

  it('un backup formato 1 se importa y queda v2 en memoria; restaurado, abre con la misma frase', async () => {
    const { store } = await openVault();
    await store.createTransaction(baseInput);
    const v1Text = await asFormat1(await exportText(store));
    const staged = await stageBackup(new File([v1Text], 'b.json'), PASSPHRASE);
    expect(staged.meta.cryptoVersion).toBe(2);
    expect(staged.meta.faceId).toBeUndefined();
    expect(staged.summary.counts.transactions).toBe(1);

    const { adapter, name } = freshDb();
    await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
    const dek = await unlockVault(reopen(name), PASSPHRASE);
    const reopened = new VaultStore(reopen(name), dek);
    await reopened.load();
    expect(reopened.getSnapshot().transactions).toHaveLength(1);
  });

  it('formato 1 con un payload v4 (sin importRows, F9) se restaura con importRows: []', async () => {
    const payload = {
      kind: 'billetera-backup-payload',
      dataVersion: 4,
      exportedOn: '2026-12-02',
      collections: {
        settings: [{ id: SETTINGS_ID, dataVersion: 4 }],
        accounts: DEFAULT_ACCOUNTS,
        categories: DEFAULT_CATEGORIES,
        cards: [],
        transactions: [],
        cardPayments: [],
      },
      pad: '',
    };
    const v1Text = await asFormat1(await sealHand(payload));
    const staged = await stageBackup(new File([v1Text], 'b.json'), PASSPHRASE);
    expect(staged.summary.dataVersion).toBe(4);
    const { adapter, name } = freshDb();
    await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
    const dek = await unlockVault(reopen(name), PASSPHRASE);
    const reopened = new VaultStore(reopen(name), dek);
    await reopened.load();
    expect(reopened.getSnapshot().importRows).toStrictEqual([]);
    expect((await reopened.exportData()).settings.dataVersion).toBe(DATA_VERSION);
  });

  for (const format of [1, 2] as const) {
    it(`formato ${String(format)} con un payload v5 (sin recurringRules, F5) se restaura con recurringRules: []`, async () => {
      const payload = {
        kind: 'billetera-backup-payload',
        dataVersion: 5,
        exportedOn: '2026-12-02',
        collections: {
          settings: [{ id: SETTINGS_ID, dataVersion: 5 }],
          accounts: DEFAULT_ACCOUNTS,
          categories: DEFAULT_CATEGORIES,
          cards: [],
          transactions: [],
          cardPayments: [],
          importRows: [],
        },
        pad: '',
      };
      const sealed = await sealHand(payload);
      const text = format === 1 ? await asFormat1(sealed) : sealed;
      const staged = await stageBackup(new File([text], 'b.json'), PASSPHRASE);
      expect(staged.summary.dataVersion).toBe(5);
      const { adapter, name } = freshDb();
      await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
      const dek = await unlockVault(reopen(name), PASSPHRASE);
      const reopened = new VaultStore(reopen(name), dek);
      await reopened.load();
      expect(reopened.getSnapshot().recurringRules).toStrictEqual([]);
      expect((await reopened.exportData()).settings.dataVersion).toBe(DATA_VERSION);
    });
  }

  for (const format of [1, 2] as const) {
    it(`formato ${String(format)} con un payload v6 (con recurringRules y sin goals, F6) se restaura con goals: []`, async () => {
      const payload = {
        kind: 'billetera-backup-payload',
        dataVersion: 6,
        exportedOn: '2026-12-02',
        collections: {
          settings: [{ id: SETTINGS_ID, dataVersion: 6 }],
          accounts: DEFAULT_ACCOUNTS,
          categories: DEFAULT_CATEGORIES,
          cards: [],
          transactions: [],
          cardPayments: [],
          importRows: [],
          recurringRules: [],
        },
        pad: '',
      };
      const sealed = await sealHand(payload);
      const text = format === 1 ? await asFormat1(sealed) : sealed;
      const staged = await stageBackup(new File([text], 'b.json'), PASSPHRASE);
      expect(staged.summary.dataVersion).toBe(6);
      const { adapter, name } = freshDb();
      await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
      const dek = await unlockVault(reopen(name), PASSPHRASE);
      const reopened = new VaultStore(reopen(name), dek);
      await reopened.load();
      expect(reopened.getSnapshot().goals).toStrictEqual([]);
      expect((await reopened.exportData()).settings.dataVersion).toBe(DATA_VERSION);
    });
  }

  for (const format of [1, 2] as const) {
    it(`formato ${String(format)} con un payload v7 (sin marcas de resumen de tarjeta, R4) se restaura y migra a la 8`, async () => {
      const payload = {
        kind: 'billetera-backup-payload',
        dataVersion: 7,
        exportedOn: '2026-12-02',
        collections: {
          settings: [{ id: SETTINGS_ID, dataVersion: 7 }],
          accounts: DEFAULT_ACCOUNTS,
          categories: DEFAULT_CATEGORIES,
          cards: [],
          transactions: [],
          cardPayments: [],
          importRows: [],
          recurringRules: [],
          goals: [],
        },
        pad: '',
      };
      const sealed = await sealHand(payload);
      const text = format === 1 ? await asFormat1(sealed) : sealed;
      const staged = await stageBackup(new File([text], 'b.json'), PASSPHRASE);
      expect(staged.summary.dataVersion).toBe(7);
      const { adapter, name } = freshDb();
      await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
      const dek = await unlockVault(reopen(name), PASSPHRASE);
      const reopened = new VaultStore(reopen(name), dek);
      await reopened.load();
      expect(reopened.getSnapshot().importRows).toStrictEqual([]);
      expect((await reopened.exportData()).settings.dataVersion).toBe(DATA_VERSION);
      expect(DATA_VERSION).toBe(11);
    });
  }

  for (const format of [1, 2] as const) {
    it(`formato ${String(format)} con un payload v9 (sin presupuestos, F10) se restaura y migra a la 10`, async () => {
      const payload = {
        kind: 'billetera-backup-payload',
        dataVersion: 9,
        exportedOn: '2026-12-02',
        collections: {
          settings: [{ id: SETTINGS_ID, dataVersion: 9 }],
          accounts: DEFAULT_ACCOUNTS,
          categories: DEFAULT_CATEGORIES,
          cards: [],
          transactions: [],
          cardPayments: [],
          importRows: [],
          recurringRules: [],
          goals: [],
        },
        pad: '',
      };
      const sealed = await sealHand(payload);
      const text = format === 1 ? await asFormat1(sealed) : sealed;
      const staged = await stageBackup(new File([text], 'b.json'), PASSPHRASE);
      expect(staged.summary.dataVersion).toBe(9);
      const { adapter, name } = freshDb();
      await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
      const dek = await unlockVault(reopen(name), PASSPHRASE);
      const reopened = new VaultStore(reopen(name), dek);
      await reopened.load();
      expect(reopened.getSnapshot().budgets).toStrictEqual([]);
      expect((await reopened.exportData()).settings.dataVersion).toBe(DATA_VERSION);
      expect(DATA_VERSION).toBe(11);
    });
  }

  for (const format of [1, 2] as const) {
    it(`formato ${String(format)} con un payload v8 (sin pagos mínimos, R4b) se restaura y migra a la 9`, async () => {
      const payload = {
        kind: 'billetera-backup-payload',
        dataVersion: 8,
        exportedOn: '2026-12-02',
        collections: {
          settings: [{ id: SETTINGS_ID, dataVersion: 8 }],
          accounts: DEFAULT_ACCOUNTS,
          categories: DEFAULT_CATEGORIES,
          cards: [{ id: '55555555-5555-4555-8555-555555555555', name: 'Tarjeta vieja', closingDay: 28, dueDay: 8, archived: false, overrides: [{ period: '2026-11', closing: '2026-11-26', due: '2026-12-04' }] }],
          transactions: [],
          cardPayments: [],
          importRows: [],
          recurringRules: [],
          goals: [],
        },
        pad: '',
      };
      const sealed = await sealHand(payload);
      const text = format === 1 ? await asFormat1(sealed) : sealed;
      const staged = await stageBackup(new File([text], 'b.json'), PASSPHRASE);
      expect(staged.summary.dataVersion).toBe(8);
      const { adapter, name } = freshDb();
      await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
      const dek = await unlockVault(reopen(name), PASSPHRASE);
      const reopened = new VaultStore(reopen(name), dek);
      await reopened.load();
      expect(reopened.getSnapshot().cards[0]?.overrides).toStrictEqual([{ period: '2026-11', closing: '2026-11-26', due: '2026-12-04' }]);
      expect((await reopened.exportData()).settings.dataVersion).toBe(DATA_VERSION);
      expect(DATA_VERSION).toBe(11);
    });
  }

  for (const format of [1, 2] as const) {
    it(`formato ${String(format)} con un payload v10 (sin créditos, F11) se restaura y migra a la 11`, async () => {
      const payload = {
        kind: 'billetera-backup-payload',
        dataVersion: 10,
        exportedOn: '2026-12-21',
        collections: {
          settings: [{ id: SETTINGS_ID, dataVersion: 10 }],
          accounts: DEFAULT_ACCOUNTS,
          categories: DEFAULT_CATEGORIES,
          cards: [],
          transactions: [],
          cardPayments: [],
          importRows: [],
          recurringRules: [],
          goals: [],
          budgets: [],
        },
        pad: '',
      };
      const sealed = await sealHand(payload);
      const text = format === 1 ? await asFormat1(sealed) : sealed;
      const staged = await stageBackup(new File([text], 'b.json'), PASSPHRASE);
      expect(staged.summary.dataVersion).toBe(10);
      const { adapter, name } = freshDb();
      await restoreVault(adapter, staged, ALLOWED, { replaceExisting: false });
      const dek = await unlockVault(reopen(name), PASSPHRASE);
      const reopened = new VaultStore(reopen(name), dek);
      await reopened.load();
      expect(reopened.getSnapshot().credits).toStrictEqual([]);
      expect((await reopened.exportData()).settings.dataVersion).toBe(DATA_VERSION);
      expect(DATA_VERSION).toBe(11);
    });
  }

  it('formato 1 con la frase incorrecta da WrongPassphraseError', async () => {
    const { store } = await openVault();
    const v1Text = await asFormat1(await exportText(store));
    await expect(stageBackup(new File([v1Text], 'b.json'), 'otra frase totalmente distinta')).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
  });

  it('formato 2: la DEK envuelta adulterada no se distingue de una frase incorrecta', async () => {
    const { store } = await openVault();
    const text = tamper(await exportText(store), 'wrappedDek', 'ciphertext', flip(0));
    await expect(stageBackup(new File([text], 'b.json'), PASSPHRASE)).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('formato 2: el verificador adulterado da CorruptBackupError con la frase correcta', async () => {
    const { store } = await openVault();
    const text = tamper(await exportText(store), 'verifier', 'ciphertext', flip(0));
    await expect(stageBackup(new File([text], 'b.json'), PASSPHRASE)).rejects.toBeInstanceOf(CorruptBackupError);
  });

  it('stageBackupWithKey solo acepta formato 2', async () => {
    const { store } = await openVault();
    const v1Text = await asFormat1(await exportText(store));
    await expect(stageBackupWithKey(v1Text, key)).rejects.toBeInstanceOf(BackupFormatError);
  });

  it('restaurar nunca escribe una meta con copia de Face ID', async () => {
    const { store } = await openVault();
    const staged = await stageBackupWithKey(await exportText(store), key);
    const faceId = {
      credentialId: new Uint8Array([1]),
      prfSalt: new Uint8Array(32),
      wrappedDek: { iv: new Uint8Array(12), ciphertext: new Uint8Array(48) },
    };
    const { adapter } = freshDb();
    await expect(
      restoreVault(adapter, { ...staged, meta: { ...staged.meta, faceId } }, ALLOWED, { replaceExisting: false }),
    ).rejects.toBeInstanceOf(InvalidVaultError);
    expect(await adapter.getMeta()).toBeUndefined();
  });
});
