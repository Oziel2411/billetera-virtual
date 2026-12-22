// VaultStore con el resumen de tarjeta (docs/PLAN-R4.md §5). Datos inventados (galicia-visa.fixture).
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import {
  DEFAULT_CATEGORIES,
  InvalidEntityError,
  SETTINGS_ID,
  ValidationError,
  classifyStatement,
  isRecord,
  parseGaliciaVisa,
  planStatementDates,
  readString,
  statementFor,
  statementPeriodOf,
} from '../domain';
import type { Card, GaliciaStatement, StatementLine, YearMonth } from '../domain';
import { DEFAULT_CONSUMOS, statementItems } from '../domain/galicia-visa.fixture';
import type { FixtureConsumo } from '../domain/galicia-visa.fixture';
import { DexieAdapter, EncryptedRepo } from '../storage';
import type { StorageAdapter } from '../storage';
import { CardStatementBatchError, CorruptDataError } from './errors';
import { DATA_VERSION, VaultStore } from './vault-store';
import type { CardStatementBatchInput, CardStatementDecision, VaultSnapshot } from './vault-store';

let key: CryptoKey;
beforeAll(async () => {
  key = await deriveKey('una frase larga para las pruebas', generateSalt(), KDF_ITERATIONS);
});

const opened: { adapter: DexieAdapter; name: string }[] = [];
let counter = 0;
function freshDb(): { adapter: DexieAdapter; name: string } {
  const name = `card-statement-${String(Date.now())}-${String(counter++)}`;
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

const groceriesId = DEFAULT_CATEGORIES[0]?.id ?? '';
const NOV = '2026-11' as YearMonth;

/** El valor, o falla el test si falta. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Falta un dato del fixture.');
  return value;
}

async function openStore(): Promise<{ store: VaultStore; adapter: DexieAdapter; name: string; card: Card }> {
  const { adapter, name } = freshDb();
  const store = new VaultStore(adapter, key);
  await store.load();
  // La app espera el cierre el 26: el PDF dice 27.
  const card = await store.createCard({ name: 'Visa', closingDay: 26, dueDay: 9 });
  return { store, adapter, name, card };
}

function statementOf(consumos: readonly FixtureConsumo[] = DEFAULT_CONSUMOS): GaliciaStatement {
  return parseGaliciaVisa(statementItems({ consumos }));
}

function byIdSnapshot(snapshot: VaultSnapshot): unknown {
  const sort = <T extends { id: string }>(items: readonly T[]): T[] => [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { ...snapshot, transactions: sort(snapshot.transactions), importRows: sort(snapshot.importRows), cards: sort(snapshot.cards) };
}

async function expectRoundTrip(store: VaultStore, name: string): Promise<void> {
  const other = new VaultStore(reopen(name), key);
  await other.load();
  expect(byIdSnapshot(other.getSnapshot())).toStrictEqual(byIdSnapshot(store.getSnapshot()));
}

function line(statement: GaliciaStatement, index: number): StatementLine {
  const found = statement.lines[index];
  if (found === undefined) throw new Error('sin línea');
  return found;
}

function inputFor(card: Card, store: VaultStore, statement: GaliciaStatement, decisions: CardStatementDecision[]): CardStatementBatchInput {
  const s = store.getSnapshot();
  const dates = planStatementDates(card, NOV, statement.dates, s.cardPayments, statement.minimumPayment);
  return { cardId: card.id, period: NOV, dates: dates.applied, decisions };
}

describe('importCardStatement', () => {
  it('ida y vuelta: compra, cuotas, lo que falta, cargo, ignorar y las fechas del PDF', async () => {
    const { store, name, card } = await openStore();
    const statement = statementOf();
    expect(statementPeriodOf(card, statement.dates.closing)?.period).toBe(NOV);
    const decisions: CardStatementDecision[] = [
      { kind: 'create', line: line(statement, 0), categoryId: groceriesId }, // 03/03 sin compra: lo que falta
      { kind: 'create', line: line(statement, 1), categoryId: groceriesId }, // en un pago
      { kind: 'create', line: line(statement, 2), categoryId: groceriesId }, // en dólares
      { kind: 'create', line: line(statement, 3), categoryId: groceriesId }, // 01/06
      { kind: 'ignore', item: line(statement, 4) },
      { kind: 'charge', charge: must(statement.charges[0]), categoryId: groceriesId },
      { kind: 'ignore', item: must(statement.charges[2]) },
    ];
    const result = await store.importCardStatement(inputFor(card, store, statement, decisions));
    expect(result).toStrictEqual({ rows: 7, created: 5 });

    const s = store.getSnapshot();
    const saved = s.cards.find((item) => item.id === card.id);
    expect(saved?.overrides).toStrictEqual([
      { period: '2026-10', closing: '2026-10-29', due: '2026-11-10' },
      { period: '2026-11', closing: '2026-11-27', due: '2026-12-09', minimumPaymentMinor: 1_234_500 },
      { period: '2026-12', closing: '2026-12-23', due: '2027-01-05' },
    ]);
    const notes = s.transactions.map((tx) => [tx.note, tx.currency, tx.amountMinor, tx.source.kind === 'card' ? tx.source.installments : 0, tx.date]);
    expect(notes).toStrictEqual([
      ['Cuota 3 de 3 · TIENDA EJEMPLO', 'ARS', 12_000_00, 1, '2026-11-27'],
      ['SUPERMERCADO EJEMPLO', 'ARS', 33_333_33, 1, '2026-11-03'],
      ['SERVICIO WEB* ab12CdEfGUSD 20,00', 'USD', 20_00, 1, '2026-11-05'],
      ['FARMACIA INVENTADA', 'ARS', 30_000_00, 6, '2026-11-12'],
      ['INTERESES FINANCIACION', 'ARS', 1_111_11, 1, '2026-11-27'],
    ]);
    expect(s.importRows.every((mark) => mark.provider === 'galicia-visa')).toBe(true);
    expect(s.importRows.map((mark) => mark.decision).sort()).toStrictEqual(
      ['ignored', 'ignored', 'imported', 'imported', 'imported', 'imported', 'imported'].sort(),
    );
    await expectRoundTrip(store, name);

    // Volver a abrir el mismo PDF: lo procesado no se muestra.
    const again = classifyStatement(statement, saved ?? card, NOV, s.transactions, s.importRows);
    expect(again.pending.map((p) => p.line.key)).toStrictEqual([line(statement, 5).key]);
    expect(again.charges).toHaveLength(1);
  });

  it('el mes siguiente, la cuota 02/06 se marca sola con la misma compra', async () => {
    const { store, card } = await openStore();
    const november = statementOf([{ date: '12-11-26', reference: 'FARMACIA INVENTADA', installment: '01/06', voucher: '778899', ars: 5_000_00 }]);
    await store.importCardStatement(inputFor(card, store, november, [{ kind: 'create', line: line(november, 0), categoryId: groceriesId }]));
    const s = store.getSnapshot();
    const december = parseGaliciaVisa(
      statementItems({
        consumos: [{ date: '12-11-26', reference: 'FARMACIA INVENTADA', installment: '02/06', voucher: '111222', ars: 5_000_00 }],
        dates: ['27-Nov-26', '09-Dic-26', '23-Dic-26', '05-Ene-27', '27-Ene-27', '08-Feb-27'],
      }),
    );
    const saved = must(s.cards.find((item) => item.id === card.id));
    const result = classifyStatement(december, saved, '2026-12' as YearMonth, s.transactions, s.importRows);
    expect(result.auto).toHaveLength(1);
    const auto = must(result.auto[0]);
    await store.importCardStatement({
      cardId: card.id,
      period: '2026-12' as YearMonth,
      dates: [],
      decisions: [{ kind: 'match', line: auto.line, transactionId: auto.transactionId }],
    });
    const marks = store.getSnapshot().importRows.filter((mark) => mark.transactionId === auto.transactionId);
    expect(marks).toHaveLength(2);

    // Borrar la compra devuelve a pendientes todas sus cuotas.
    await store.deleteTransaction(auto.transactionId);
    expect(store.getSnapshot().importRows).toStrictEqual([]);
  });

  it('una compra en cuotas se crea una sola vez (already-imported), en disco o en el mismo lote', async () => {
    const { store, card } = await openStore();
    const statement = statementOf([{ date: '12-10-26', reference: 'FARMACIA INVENTADA', installment: '02/06', voucher: '1', ars: 5_000_00 }]);
    const october = statementOf([{ date: '12-10-26', reference: 'FARMACIA INVENTADA', installment: '01/06', voucher: '1', ars: 5_000_00 }]);
    await store.importCardStatement({
      cardId: card.id,
      period: '2026-10' as YearMonth,
      dates: [],
      decisions: [{ kind: 'create', line: line(october, 0), categoryId: groceriesId }],
    });
    const error = await store
      .importCardStatement({ cardId: card.id, period: NOV, dates: [], decisions: [{ kind: 'create', line: line(statement, 0), categoryId: groceriesId }] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CardStatementBatchError);
    expect((error as CardStatementBatchError).validation.code).toBe('already-imported');
  });

  it('atomicidad: una decisión inválida no guarda nada, ni las fechas', async () => {
    const { store, card } = await openStore();
    const statement = statementOf();
    const before = store.getSnapshot();
    const income = must(DEFAULT_CATEGORIES.find((category) => category.kind === 'income'));
    const error = await store
      .importCardStatement(
        inputFor(card, store, statement, [
          { kind: 'create', line: line(statement, 1), categoryId: groceriesId },
          { kind: 'create', line: line(statement, 2), categoryId: income.id },
        ]),
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CardStatementBatchError);
    expect((error as CardStatementBatchError).item).toBe(line(statement, 2));
    expect(store.getSnapshot()).toBe(before);
  });

  it('la misma línea dos veces en el lote → already-imported', async () => {
    const { store, card } = await openStore();
    const statement = statementOf();
    const decisions: CardStatementDecision[] = [
      { kind: 'ignore', item: line(statement, 1) },
      { kind: 'create', line: line(statement, 1), categoryId: groceriesId },
    ];
    await expect(store.importCardStatement(inputFor(card, store, statement, decisions))).rejects.toBeInstanceOf(CardStatementBatchError);
  });

  it('un resumen con pagos: setStatementDates falla y no se guarda nada', async () => {
    const { store, card } = await openStore();
    const statement = statementOf();
    const dates = planStatementDates(card, NOV, statement.dates, []).applied;
    await store.createPayment({ cardId: card.id, statement: NOV, date: '2026-12-05', debtCurrency: 'ARS', appliedMinor: 1_00 });
    const before = store.getSnapshot();
    await expect(
      store.importCardStatement({ cardId: card.id, period: NOV, dates, decisions: [{ kind: 'ignore', item: line(statement, 1) }] }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(store.getSnapshot()).toBe(before);
  });

  it('"Ya lo cargué" y "Anular la compra"', async () => {
    const { store, card } = await openStore();
    const manual = await store.createTransaction({
      date: '2026-11-03',
      amountMinor: 33_333_33,
      currency: 'ARS',
      categoryId: groceriesId,
      source: { kind: 'card', cardId: card.id, installments: 1 },
      note: '',
    });
    const refunded = await store.createTransaction({
      date: '2026-11-10',
      amountMinor: 2_500_00,
      currency: 'ARS',
      categoryId: groceriesId,
      source: { kind: 'card', cardId: card.id, installments: 1 },
      note: '',
    });
    const statement = statementOf([
      { date: '03-11-26', reference: 'SUPERMERCADO EJEMPLO', voucher: '012345', ars: 33_333_33 },
      { date: '21-11-26', reference: 'DEVOLUCION EJEMPLO', voucher: '000333', ars: -2_500_00 },
    ]);
    await store.importCardStatement(
      inputFor(card, store, statement, [
        { kind: 'match', line: line(statement, 0), transactionId: manual.id },
        { kind: 'cancel-purchase', line: line(statement, 1), transactionId: refunded.id },
      ]),
    );
    const s = store.getSnapshot();
    expect(s.transactions.map((tx) => tx.id)).toStrictEqual([manual.id]);
    expect(s.importRows.map((mark) => mark.decision).sort()).toStrictEqual(['matched', 'refunded']);

    // El mismo movimiento no se vincula a otra línea.
    const other = statementOf([{ date: '03-11-26', reference: 'OTRA COSA', voucher: '9', ars: 33_333_33 }]);
    await expect(
      store.importCardStatement({ cardId: card.id, period: NOV, dates: [], decisions: [{ kind: 'match', line: line(other, 0), transactionId: manual.id }] }),
    ).rejects.toBeInstanceOf(CardStatementBatchError);
  });

  it('un cargo en crédito no se puede crear; una compra de otra tarjeta no se vincula', async () => {
    const { store, card } = await openStore();
    const otherCard = await store.createCard({ name: 'Otra', closingDay: 26, dueDay: 9 });
    const tx = await store.createTransaction({
      date: '2026-11-03',
      amountMinor: 33_333_33,
      currency: 'ARS',
      categoryId: groceriesId,
      source: { kind: 'card', cardId: otherCard.id, installments: 1 },
      note: '',
    });
    const statement = statementOf();
    await expect(
      store.importCardStatement({ cardId: card.id, period: NOV, dates: [], decisions: [{ kind: 'match', line: line(statement, 1), transactionId: tx.id }] }),
    ).rejects.toBeInstanceOf(CardStatementBatchError);
  });

  it('en la base cruda no aparecen la referencia ni la clave', async () => {
    const { store, card, name } = await openStore();
    const statement = statementOf();
    await store.importCardStatement(inputFor(card, store, statement, [{ kind: 'create', line: line(statement, 1), categoryId: groceriesId }]));
    const raw = new Dexie(name);
    await raw.open();
    try {
      const json = JSON.stringify(await raw.table<Record<string, unknown>>('records').toArray());
      for (const secret of ['SUPERMERCADO', 'galicia-visa', '9999', '012345']) expect(json).not.toContain(secret);
    } finally {
      raw.close();
    }
  });
});

describe('dataVersion 8', () => {
  it('invariante: una marca de un resumen de tarjeta con dataVersion 7 → CorruptDataError', async () => {
    const { store, adapter, name, card } = await openStore();
    const statement = statementOf();
    await store.importCardStatement(inputFor(card, store, statement, [{ kind: 'ignore', item: line(statement, 1) }]));
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 7 });
    await expect(new VaultStore(reopen(name), key).load()).rejects.toBeInstanceOf(CorruptDataError);
  });

  it('una bóveda v7 con marcas de Mercado Pago carga y migra a la versión actual', async () => {
    const { adapter, name } = freshDb();
    await new VaultStore(adapter, key).load();
    await anyRepo(adapter, 'importRows').put({ id: '99999999-0000-4000-8000-0000000000aa', provider: 'mercadopago', key: '9|SETTLEMENT|x|1.00', decision: 'ignored' });
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 7, futuro: true });
    const store = new VaultStore(reopen(name), key);
    await store.load();
    expect(store.getSnapshot().importRows).toHaveLength(1);
    const settings = await anyRepo(adapter, 'settings').get(SETTINGS_ID);
    expect(settings?.['dataVersion']).toBe(DATA_VERSION);
    expect(settings?.['futuro']).toBe(true);
  });
});

describe('R4b: el resumen anterior y el pago mínimo', () => {
  it('reabrir el mismo PDF corrige el cierre anterior: las compras del 30 y 31 de octubre pasan a noviembre, sin duplicar nada', async () => {
    const { adapter, name } = freshDb();
    const store = new VaultStore(adapter, key);
    await store.load();
    // La tarjeta cierra ~31: el banco cerró octubre el 29.
    const card = await store.createCard({ name: 'Visa', closingDay: 31, dueDay: 10 });
    const statement = statementOf([
      { date: '30-10-26', reference: 'COMPRA DEL 30', voucher: '1', ars: 10_000_00 },
      { date: '31-10-26', reference: 'COMPRA DEL 31', voucher: '2', ars: 20_000_00 },
    ]);
    // Como lo importó R4: solo el resumen actual y el siguiente.
    const oldPlan = planStatementDates(card, NOV, { ...statement.dates, previousClosing: null, previousDue: null }, []);
    await store.importCardStatement({
      cardId: card.id,
      period: NOV,
      dates: oldPlan.applied,
      decisions: statement.lines.map((item) => ({ kind: 'create', line: item, categoryId: groceriesId })),
    });
    const periodsOf = (s: VaultSnapshot): (YearMonth | null)[] => {
      const saved = must(s.cards.find((item) => item.id === card.id));
      return s.transactions.map((tx) => statementFor(saved, tx.date));
    };
    expect(periodsOf(store.getSnapshot())).toStrictEqual(['2026-10', '2026-10']);

    // Se vuelve a abrir el PDF: solo faltan las fechas de octubre (y el mínimo de noviembre).
    const s = store.getSnapshot();
    const saved = must(s.cards.find((item) => item.id === card.id));
    const plan = planStatementDates(saved, NOV, statement.dates, s.cardPayments, statement.minimumPayment);
    expect(plan.applied.map((item) => item.period)).toStrictEqual(['2026-10', '2026-11']);
    const classified = classifyStatement(statement, plan.card, NOV, s.transactions, s.importRows);
    expect(classified.pending).toHaveLength(0);
    const result = await store.importCardStatement({ cardId: card.id, period: NOV, dates: plan.applied, decisions: [] });
    expect(result).toStrictEqual({ rows: 0, created: 0 });
    expect(store.getSnapshot().transactions).toHaveLength(2);
    expect(periodsOf(store.getSnapshot())).toStrictEqual([NOV, NOV]);
    const november = must(must(store.getSnapshot().cards.find((item) => item.id === card.id)).overrides.find((o) => o.period === NOV));
    expect(november.minimumPaymentMinor).toBe(12_345_00);
    await expectRoundTrip(store, name);
  });

  it('invariante: un pago mínimo guardado con dataVersion 8 → CorruptDataError', async () => {
    const { store, adapter, name, card } = await openStore();
    const statement = statementOf();
    const plan = planStatementDates(card, NOV, statement.dates, [], statement.minimumPayment);
    await store.importCardStatement({ cardId: card.id, period: NOV, dates: plan.applied, decisions: [] });
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 8 });
    await expect(new VaultStore(reopen(name), key).load()).rejects.toBeInstanceOf(CorruptDataError);
  });

  it('una bóveda v8 con correcciones sin mínimo carga y migra a la 9', async () => {
    const { store, adapter, name, card } = await openStore();
    const statement = statementOf();
    const plan = planStatementDates(card, NOV, statement.dates, [], null);
    await store.importCardStatement({ cardId: card.id, period: NOV, dates: plan.applied, decisions: [] });
    await anyRepo(adapter, 'settings').put({ id: SETTINGS_ID, dataVersion: 8 });
    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect((await anyRepo(adapter, 'settings').get(SETTINGS_ID))?.['dataVersion']).toBe(11);
  });
});

describe('importCardStatement y créditos (F11)', () => {
  it('Anular la compra de un gasto que pagaba una cuota: la cuota vuelve a sin pagar y la bóveda reabre', async () => {
    const { store, name, card } = await openStore();
    const credit = await store.createCredit(
      {
        provider: 'Mercado Crédito',
        description: 'Ejemplo',
        categoryId: groceriesId,
        currency: 'ARS',
        purchaseDate: '2026-11-01',
        count: 2,
        amount: { kind: 'installment', amountMinor: 2_500_00 },
        firstDue: '2026-11-10',
      },
      new Date('2026-11-20T15:00:00Z'),
    );
    const refunded = await store.createTransaction({
      date: '2026-11-10',
      amountMinor: 2_500_00,
      currency: 'ARS',
      categoryId: groceriesId,
      source: { kind: 'card', cardId: card.id, installments: 1 },
      note: '',
    });
    await store.linkInstallment(credit.id, 1, refunded.id);
    const statement = statementOf([{ date: '21-11-26', reference: 'DEVOLUCION EJEMPLO', voucher: '000333', ars: -2_500_00 }]);
    await store.importCardStatement(
      inputFor(card, store, statement, [{ kind: 'cancel-purchase', line: line(statement, 0), transactionId: refunded.id }]),
    );
    expect(store.getSnapshot().credits[0]?.installments[0]?.payment).toBeUndefined();
    const other = new VaultStore(reopen(name), key);
    await other.load();
    expect(other.getSnapshot().transactions.some((tx) => tx.id === refunded.id)).toBe(false);
    expect(other.getSnapshot().credits[0]?.installments[0]?.payment).toBeUndefined();
  });
});
