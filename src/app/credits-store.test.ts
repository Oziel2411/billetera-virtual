// VaultStore con créditos (docs/PLAN-F11.md §3). Datos inventados: montos redondos, ids que empiezan con 9.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import {
  DEFAULT_CATEGORIES,
  InvalidEntityError,
  MP_ACCOUNT_ID,
  SETTINGS_ID,
  ValidationError,
  budgetLines,
  classifyRows,
  isRecord,
  isYearMonth,
  monthSummary,
  parseMpReport,
  readString,
} from '../domain';
import type { CreditInput, MpRow, ValidationCode, YearMonth } from '../domain';
import { mpReportTextV2 } from '../domain/mp-report.fixture';
import { DexieAdapter, EncryptedRepo } from '../storage';
import type { StorageAdapter } from '../storage';
import { CorruptDataError, ImportBatchError } from './errors';
import { DATA_VERSION, VaultStore } from './vault-store';

let key: CryptoKey;
beforeAll(async () => {
  key = await deriveKey('una frase larga para las pruebas', generateSalt(), KDF_ITERATIONS);
});

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function freshDb(): { adapter: DexieAdapter; name: string } {
  const name = `credits-store-${String(Date.now())}-${String(counter++)}`;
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
  for (const { adapter, name } of opened.splice(0)) {
    adapter.close();
    await Dexie.delete(name);
  }
});

function anyRepo(adapter: StorageAdapter, store: string): EncryptedRepo<Record<string, unknown> & { id: string }> {
  return new EncryptedRepo(adapter, key, store, (v: unknown) => {
    if (!isRecord(v)) throw new InvalidEntityError(store, 'root');
    return { ...v, id: readString(v, store, 'id') };
  });
}

async function codeOf(promise: Promise<unknown>): Promise<ValidationCode | undefined> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ValidationError) return error.code;
    throw error;
  }
  return undefined;
}

const NOW = new Date('2026-12-21T15:00:00Z');

function ym(text: string): YearMonth {
  if (!isYearMonth(text)) throw new Error('mes inválido');
  return text;
}
const MP = MP_ACCOUNT_ID ?? '';
const HOGAR = DEFAULT_CATEGORIES.find((category) => category.kind === 'expense')?.id ?? '';

const HELADERA: CreditInput = {
  provider: 'Mercado Crédito',
  description: 'Heladera',
  categoryId: HOGAR,
  currency: 'ARS',
  purchaseDate: '2026-12-15',
  cashPriceMinor: 60_000_000,
  count: 12,
  amount: { kind: 'installment', amountMinor: 5_800_000 },
  firstDue: '2027-01-15',
};

async function openStore(): Promise<{ store: VaultStore; adapter: DexieAdapter; name: string }> {
  const { adapter, name } = freshDb();
  const store = new VaultStore(adapter, key);
  await store.load();
  return { store, adapter, name };
}

async function reload(name: string): Promise<VaultStore> {
  const other = new VaultStore(reopen(name), key);
  await other.load();
  return other;
}

function creditRow(id = '920000000001', amount = '600000.00'): MpRow {
  const [row] = parseMpReport(
    mpReportTextV2([{ id, method: 'digital_currency', detail: 'consumer_credits', amount, at: '2026-12-15T10:00:00.000-04:00' }]),
  ).rows;
  if (row === undefined) throw new Error('sin fila');
  return row;
}

describe('VaultStore: créditos (F11)', () => {
  it('crear, corregir, pagar y marcar: todo sobrevive a reabrir la bóveda', async () => {
    const { store, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    await store.editInstallment(credit.id, 3, { due: '2027-03-16', amountMinor: 5_800_000 });
    await store.editCredit(credit.id, { provider: 'Mercado Crédito', description: 'Heladera nueva', categoryId: HOGAR, cashPriceMinor: null });
    const { transaction } = await store.payInstallments(credit.id, [1], { date: '2027-01-15', accountId: MP });
    await store.markInstallmentPaid(credit.id, 2, '2027-02-15');

    const other = await reload(name);
    const saved = other.getSnapshot().credits[0];
    expect(saved).toMatchObject({ description: 'Heladera nueva', lastAccountId: MP });
    expect(Object.hasOwn(saved ?? {}, 'cashPriceMinor')).toBe(false);
    expect(saved?.installments[2]?.due).toBe('2027-03-16');
    expect(saved?.installments[0]?.payment).toStrictEqual({ kind: 'transaction', date: '2027-01-15', transactionId: transaction.id });
    expect(saved?.installments[1]?.payment).toStrictEqual({ kind: 'none', date: '2027-02-15' });
    expect(other.getSnapshot().transactions.find((tx) => tx.id === transaction.id)).toMatchObject({
      amountMinor: 5_800_000,
      creditId: credit.id,
      creditInstallment: 1,
      note: 'Cuota 1 de 12 · Heladera nueva',
    });
  });

  it('pagar con "Me cobraron menos" crea un solo gasto por lo cobrado', async () => {
    const { store } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const { transaction } = await store.payInstallments(credit.id, [11, 12], { date: '2027-06-10', accountId: MP, chargedMinor: 11_000_000 });
    expect(transaction.amountMinor).toBe(11_000_000);
    expect(await codeOf(store.payInstallments(credit.id, [10], { date: '2027-06-10', accountId: MP, chargedMinor: 5_800_000 }))).toBe('invalid-amount');
  });

  it('coherencia: pagar una cuota suma su monto al Resumen (flujo) y al presupuesto del mes del pago, y nada más', async () => {
    const { store } = await openStore();
    const before = store.getSnapshot();
    const credit = await store.createCredit(HELADERA, NOW);
    const budget = await store.createBudget({ scope: { kind: 'category', categoryId: HOGAR }, currency: 'ARS', amountMinor: 10_000_000 }, NOW);
    const spentIn = (month: string): number => {
      const s = store.getSnapshot();
      return monthSummary(ym(month), s.transactions, s.cards, s.categories).byCurrency.ARS.expense;
    };
    expect(spentIn('2026-12')).toBe(monthSummary(ym('2026-12'), before.transactions, before.cards, before.categories).byCurrency.ARS.expense);
    expect(spentIn('2027-01')).toBe(0);
    await store.payInstallments(credit.id, [1], { date: '2027-01-14', accountId: MP });
    expect(spentIn('2027-01')).toBe(5_800_000);
    expect(spentIn('2026-12')).toBe(0);
    const s = store.getSnapshot();
    const line = budgetLines(ym('2027-01'), [budget], s.transactions, s.cards, s.categories)[0];
    expect(line?.spentMinor).toBe(5_800_000);
  });

  it('borrar el gasto de un grupo, en el Historial, desmarca las cuotas en la misma escritura', async () => {
    const { store, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const { transaction } = await store.payInstallments(credit.id, [1, 2, 3], { date: '2027-01-15', accountId: MP });
    await store.deleteTransaction(transaction.id);
    const other = await reload(name);
    expect(other.getSnapshot().credits[0]?.installments.every((item) => item.payment === undefined)).toBe(true);
    expect(other.getSnapshot().transactions.some((tx) => tx.id === transaction.id)).toBe(false);
  });

  it('deshacer: un gasto creado se borra; uno vinculado ("Ya está cargado") queda sin la marca', async () => {
    const { store, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const paid = await store.payInstallments(credit.id, [1], { date: '2027-01-15', accountId: MP });
    await store.unpayInstallment(credit.id, 1);
    expect(store.getSnapshot().transactions.some((tx) => tx.id === paid.transaction.id)).toBe(false);

    const manual = await store.createTransaction({
      date: '2027-02-14',
      amountMinor: 5_800_000,
      currency: 'ARS',
      categoryId: HOGAR,
      source: { kind: 'account', accountId: MP },
      note: 'cargado a mano',
    });
    const linked = await store.linkInstallment(credit.id, 2, manual.id);
    expect(linked.transaction).toMatchObject({ id: manual.id, creditId: credit.id, creditInstallment: 2 });
    expect(await codeOf(store.linkInstallment(credit.id, 3, manual.id))).toBe('invalid-credit');
    await store.unpayInstallment(credit.id, 2);
    const other = await reload(name);
    const kept = other.getSnapshot().transactions.find((tx) => tx.id === manual.id);
    expect(kept).toBeDefined();
    expect(Object.hasOwn(kept ?? {}, 'creditId')).toBe(false);
    expect(Object.hasOwn(kept ?? {}, 'creditInstallment')).toBe(false);
    expect(other.getSnapshot().credits[0]?.installments[1]?.payment).toBeUndefined();
  });

  it('borrar un crédito: con pagos da credit-has-payments; sin pagos se borra con sus marcas del import', async () => {
    const { store } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const paid = await store.payInstallments(credit.id, [1], { date: '2027-01-15', accountId: MP });
    expect(await codeOf(store.deleteCredit(credit.id))).toBe('credit-has-payments');
    await store.deleteTransaction(paid.transaction.id);
    await store.linkImportToCredit(creditRow().key, credit.id);
    await store.deleteCredit(credit.id);
    expect(store.getSnapshot().credits).toStrictEqual([]);
    expect(store.getSnapshot().importRows).toStrictEqual([]);
  });

  it('una categoría usada por un crédito no se borra', async () => {
    const { store } = await openStore();
    await store.createCredit(HELADERA, NOW);
    expect(await codeOf(store.deleteCategory(HOGAR))).toBe('in-use');
  });

  it('atomicidad: si el adapter falla, ni el gasto ni el crédito cambian', async () => {
    const { store, adapter } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const before = store.getSnapshot();
    const original = adapter.transaction.bind(adapter);
    adapter.transaction = (): Promise<void> => Promise.reject(new Error('disco lleno'));
    await expect(store.payInstallments(credit.id, [1], { date: '2027-01-15', accountId: MP })).rejects.toThrow('disco lleno');
    await expect(store.createCredit(HELADERA, NOW, creditRow().key)).rejects.toThrow('disco lleno');
    adapter.transaction = original;
    expect(store.getSnapshot()).toBe(before);
  });

  it('en la base cruda no aparecen la descripción, el proveedor ni los montos', async () => {
    const { store, name } = await openStore();
    await store.createCredit({ ...HELADERA, description: 'Heladera secreta', amount: { kind: 'installment', amountMinor: 1_234_567 } }, NOW);
    const raw = new Dexie(name);
    await raw.open();
    try {
      const rows = await raw.table<Record<string, unknown>>('records').toArray();
      const json = JSON.stringify(rows.filter((row) => row['store'] === 'credits'));
      for (const secret of ['secreta', 'Mercado', '1234567', 'installments', HOGAR]) expect(json).not.toContain(secret);
      expect(rows.some((row) => row['store'] === 'credits')).toBe(true);
    } finally {
      raw.close();
    }
  });
});

describe('VaultStore: créditos y el import de Mercado Pago (D9)', () => {
  it('"Cargar como crédito" guarda el crédito y la marca juntos; la misma fila no se carga dos veces', async () => {
    const { store, name } = await openStore();
    const row = creditRow();
    const credit = await store.createCredit({ ...HELADERA, count: 1, amount: { kind: 'installment', amountMinor: 600_000 } }, NOW, row.key);
    const other = await reload(name);
    expect(other.getSnapshot().importRows).toMatchObject([{ key: row.key, decision: 'credit', creditId: credit.id }]);
    expect(await codeOf(store.createCredit(HELADERA, NOW, row.key))).toBe('already-imported');
    expect(await codeOf(store.linkImportToCredit(row.key, credit.id))).toBe('already-imported');
    expect(store.getSnapshot().credits).toHaveLength(1);
  });

  it('al volver a abrir el reporte, una compra pendiente se carga como crédito y pasa a procesada', async () => {
    const { store } = await openStore();
    const report = parseMpReport(
      mpReportTextV2([{ id: '920000000009', method: 'digital_currency', detail: 'consumer_credits', amount: '4500.00', at: '2026-12-14T18:00:00.000-04:00' }]),
    );
    expect(classifyRows(report, store.getSnapshot().importRows).pending).toHaveLength(1);
    const row = report.rows[0];
    if (row === undefined) throw new Error('sin fila');
    await store.createCredit({ ...HELADERA, count: 1, amount: { kind: 'installment', amountMinor: row.amountMinor } }, NOW, row.key);
    const again = classifyRows(report, store.getSnapshot().importRows);
    expect(again.pending).toStrictEqual([]);
    expect(again.processed.map((item) => item.mark.decision)).toStrictEqual(['credit']);
  });

  it('dos compras iguales el mismo día: un crédito que ya tiene su fila no se vincula a otra', async () => {
    const { store } = await openStore();
    const first = creditRow('920000000041', '3000.00');
    const second = creditRow('920000000042', '3000.00');
    const credit = await store.createCredit({ ...HELADERA, count: 1, amount: { kind: 'installment', amountMinor: 300_000 } }, NOW, first.key);
    expect(await codeOf(store.linkImportToCredit(second.key, credit.id))).toBe('already-imported');
    expect(store.getSnapshot().importRows).toHaveLength(1);
  });

  it('una fila ignorada vuelve a pendientes y después se puede cargar como crédito; una marca credit también se desmarca', async () => {
    const { store } = await openStore();
    const row = creditRow();
    await store.importBatch({ accountId: MP, decisions: [{ kind: 'ignore', rows: [row] }] });
    const ignored = store.getSnapshot().importRows[0];
    if (ignored === undefined) throw new Error('sin marca');
    expect(await codeOf(store.createCredit(HELADERA, NOW, row.key))).toBe('already-imported');
    await store.unmarkImportRow(ignored.id);
    const credit = await store.createCredit(HELADERA, NOW, row.key);
    const mark = store.getSnapshot().importRows[0];
    expect(mark).toMatchObject({ decision: 'credit', creditId: credit.id });
    await store.unmarkImportRow(mark?.id ?? '');
    expect(store.getSnapshot().importRows).toStrictEqual([]);
    expect(store.getSnapshot().credits).toHaveLength(1);
  });

  it('importBatch rechaza cargar como ingreso o vincular una compra consumer_credits, y deja ignorarla', async () => {
    const { store } = await openStore();
    const row = creditRow();
    const income = DEFAULT_CATEGORIES.find((category) => category.kind === 'income')?.id ?? '';
    const manual = await store.createTransaction({
      date: '2026-12-15',
      amountMinor: row.amountMinor,
      currency: 'ARS',
      categoryId: income,
      source: { kind: 'account', accountId: MP },
      note: '',
    });
    for (const decision of [
      { kind: 'create' as const, rows: [row], categoryId: income, note: '' },
      { kind: 'match' as const, row, transactionId: manual.id },
    ]) {
      const error = await store.importBatch({ accountId: MP, decisions: [decision] }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ImportBatchError);
      expect(error instanceof ImportBatchError ? error.validation.code : null).toBe('invalid-credit');
    }
    expect(store.getSnapshot().importRows).toStrictEqual([]);
    await store.importBatch({ accountId: MP, decisions: [{ kind: 'ignore', rows: [row] }] });
    expect(store.getSnapshot().importRows).toMatchObject([{ decision: 'ignored' }]);
  });
});

describe('VaultStore: versión 11 (F11)', () => {
  it('una bóveda v10 migra a la 11, conserva claves desconocidas y queda con credits: []', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 10, futuro: { x: 1 } });
    const store = await reload(name);
    expect(store.getSnapshot().credits).toStrictEqual([]);
    const after = await anyRepo(adapter, 'settings').get(SETTINGS_ID);
    expect(after?.['dataVersion']).toBe(DATA_VERSION);
    expect(DATA_VERSION).toBe(11);
    expect(after?.['futuro']).toStrictEqual({ x: 1 });
  });

  it('invariantes con dataVersion 10: créditos, creditId o la decisión credit → CorruptDataError, sin migrar', async () => {
    const cases: readonly [string, (store: VaultStore, adapter: DexieAdapter) => Promise<void>][] = [
      ['credits', async (store) => { await store.createCredit(HELADERA, NOW); }],
      [
        'transactions',
        async (_store, adapter) => {
          await anyRepo(adapter, 'transactions').put({
            id: '99999999-0000-4000-8000-000000000701',
            date: '2027-01-15',
            amountMinor: 100,
            currency: 'ARS',
            categoryId: HOGAR,
            note: '',
            source: { kind: 'account', accountId: MP },
            creditId: '99999999-0000-4000-8000-000000000702',
            creditInstallment: 1,
          });
        },
      ],
      [
        'importRows',
        async (_store, adapter) => {
          await anyRepo(adapter, 'importRows').put({
            id: '99999999-0000-4000-8000-000000000703',
            provider: 'mercadopago',
            key: creditRow().key,
            decision: 'credit',
            creditId: '99999999-0000-4000-8000-000000000702',
          });
        },
      ],
    ];
    for (const [collection, setup] of cases) {
      const { store, adapter, name } = await openStore();
      await setup(store, adapter);
      await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 10 });
      const error = await new VaultStore(reopen(name), key).load().catch((e: unknown) => e);
      expect(error, collection).toBeInstanceOf(CorruptDataError);
      expect((await anyRepo(adapter, 'settings').get(SETTINGS_ID))?.['dataVersion'], collection).toBe(10);
    }
  });

  it('reparación: una cuota pagada con un gasto que no existe vuelve a sin pagar, y se guarda', async () => {
    const { store, adapter, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const { transaction } = await store.payInstallments(credit.id, [1], { date: '2027-01-15', accountId: MP });
    await adapter.transaction([{ type: 'delete', store: 'transactions', id: transaction.id }]);
    const repaired = await reload(name);
    expect(repaired.getSnapshot().credits[0]?.installments[0]?.payment).toBeUndefined();
    // Quedó guardado: una tercera apertura no tiene nada que reparar y ve lo mismo.
    const writes: unknown[] = [];
    const spy = reopen(name);
    const original = spy.transaction.bind(spy);
    spy.transaction = (ops) => { writes.push(ops); return original(ops); };
    const third = new VaultStore(spy, key);
    await third.load();
    expect(writes).toStrictEqual([]);
    expect(third.getSnapshot().credits[0]?.installments[0]?.payment).toBeUndefined();
  });

  it('reparación: un gasto con creditId cuya cuota está sin pagar se vuelve a vincular; si no se puede, pierde la marca', async () => {
    const { store, adapter, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const { transaction } = await store.payInstallments(credit.id, [1], { date: '2027-01-15', accountId: MP });
    // Otro gasto que dice pagar la cuota 2 (sin pagar) y otro que dice pagar la 1 (ya pagada por otro).
    const toLink = { ...transaction, id: '99999999-0000-4000-8000-000000000704', creditInstallment: 2, date: '2027-02-15' };
    const orphan = { ...transaction, id: '99999999-0000-4000-8000-000000000705', creditInstallment: 1 };
    await anyRepo(adapter, 'transactions').put(toLink);
    await anyRepo(adapter, 'transactions').put(orphan);
    const repaired = (await reload(name)).getSnapshot();
    expect(repaired.credits[0]?.installments[1]?.payment).toStrictEqual({ kind: 'transaction', date: '2027-02-15', transactionId: toLink.id, linked: true });
    const kept = repaired.transactions.find((tx) => tx.id === orphan.id);
    expect(kept).toBeDefined();
    expect(Object.hasOwn(kept ?? {}, 'creditId')).toBe(false);
    expect(repaired.transactions).toHaveLength(3);
  });

  it('reparación: una marca credit que apunta a un crédito que no existe se borra y la fila vuelve a pendientes', async () => {
    const { store, adapter, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW, creditRow().key);
    await adapter.transaction([{ type: 'delete', store: 'credits', id: credit.id }]);
    expect((await reload(name)).getSnapshot().importRows).toStrictEqual([]);
  });

  it('reparación en solo lectura: vale en memoria y el adapter no se toca', async () => {
    const { store, adapter, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const { transaction } = await store.payInstallments(credit.id, [1], { date: '2027-01-15', accountId: MP });
    await adapter.transaction([{ type: 'delete', store: 'transactions', id: transaction.id }]);
    const viewer = new VaultStore(reopen(name), key, { readOnly: true });
    await viewer.load();
    expect(viewer.getSnapshot().credits[0]?.installments[0]?.payment).toBeUndefined();
    // En disco sigue el pago roto: la próxima apertura normal lo repara.
    const raw = await anyRepo(adapter, 'credits').get(credit.id);
    expect(JSON.stringify(raw)).toContain(transaction.id);
  });

  it('dos ventanas: una borra con el estado viejo un gasto que la otra vinculó a una cuota; la bóveda sigue abriendo', async () => {
    const { store, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const manual = await store.createTransaction({
      date: '2027-01-15', amountMinor: 5_800_000, currency: 'ARS', categoryId: HOGAR, source: { kind: 'account', accountId: MP }, note: '',
    });
    const stale = await reload(name); // la otra ventana, abierta antes de vincular
    await store.linkInstallment(credit.id, 1, manual.id);
    await stale.deleteTransaction(manual.id);
    const after = await reload(name);
    expect(after.getSnapshot().transactions.some((tx) => tx.id === manual.id)).toBe(false);
    expect(after.getSnapshot().credits[0]?.installments[0]?.payment).toBeUndefined();
  });

  it('importBatch, "Anular el gasto": si el gasto pagaba una cuota, la cuota vuelve a sin pagar en la misma escritura', async () => {
    const { store, name } = await openStore();
    const credit = await store.createCredit(HELADERA, NOW);
    const at = '2027-01-15T10:00:00.000-04:00';
    const [purchase] = parseMpReport(mpReportTextV2([{ id: '900000000501', amount: '-58000.00', at }])).rows;
    if (purchase === undefined) throw new Error('sin fila');
    await store.importBatch({ accountId: MP, decisions: [{ kind: 'create', rows: [purchase], categoryId: HOGAR, note: '' }] });
    const imported = store.getSnapshot().importRows[0];
    const txId = imported?.transactionId ?? '';
    await store.linkInstallment(credit.id, 1, txId);
    const [refund] = parseMpReport(mpReportTextV2([{ id: '900000000501', type: 'REFUND', amount: '58000.00', at: '2027-01-16T10:00:00.000-04:00' }])).rows;
    if (refund === undefined || imported === undefined) throw new Error('sin fila');
    await store.importBatch({ accountId: MP, decisions: [{ kind: 'cancel-purchase', row: refund, purchaseMarkId: imported.id }] });
    expect(store.getSnapshot().credits[0]?.installments[0]?.payment).toBeUndefined();
    const after = await reload(name);
    expect(after.getSnapshot().transactions.some((tx) => tx.id === txId)).toBe(false);
    expect(after.getSnapshot().credits[0]?.installments[0]?.payment).toBeUndefined();
  });
});
