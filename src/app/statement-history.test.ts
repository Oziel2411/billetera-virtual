// Resúmenes viejos en cualquier orden (R5): ni cuotas duplicadas ni perdidas. Datos inventados.
import { beforeAll, describe, expect, it } from 'vitest';
import { KDF_ITERATIONS, deriveKey, generateSalt } from '../crypto';
import {
  DEFAULT_CATEGORIES,
  classifyStatement,
  matchCardCandidates,
  parseGaliciaVisa,
  planStatementDates,
  statementPeriodOf,
  statementTotals,
  takenTransactionIds,
} from '../domain';
import type { Card, GaliciaStatement, YearMonth } from '../domain';
import { statementItems } from '../domain/galicia-visa.fixture';
import type { FixtureConsumo } from '../domain/galicia-visa.fixture';
import { MemoryAdapter } from '../storage';
import { VaultStore } from './vault-store';
import type { CardStatementDecision } from './vault-store';

let key: CryptoKey;
beforeAll(async () => {
  key = await deriveKey('una frase larga para las pruebas', generateSalt(), KDF_ITERATIONS);
});

const categoryId = DEFAULT_CATEGORIES[0]?.id ?? '';
const PERIODS = ['2026-08', '2026-09', '2026-10', '2026-11'] as YearMonth[];
const DATES = [
  ['30-Jul-26', '10-Ago-26', '27-Ago-26', '08-Sep-26', '01-Oct-26', '13-Oct-26'],
  ['27-Ago-26', '08-Sep-26', '01-Oct-26', '13-Oct-26', '29-Oct-26', '10-Nov-26'],
  ['01-Oct-26', '13-Oct-26', '29-Oct-26', '10-Nov-26', '26-Nov-26', '09-Dic-26'],
  ['29-Oct-26', '10-Nov-26', '26-Nov-26', '09-Dic-26', '23-Dic-26', '05-Ene-27'],
];

function cuota(reference: string, date: string, number: number, count: number, ars: number, voucher = '1'): FixtureConsumo {
  const two = (n: number): string => String(n).padStart(2, '0');
  return { date, reference, installment: `${two(number)}/${two(count)}`, voucher, ars };
}

interface Options {
  /** El banco escribe distinto la misma compra cada mes. */
  readonly changeText?: boolean;
  /** Una compra que no se divide justo. */
  readonly rounding?: boolean;
  /** El "próximo cierre" que estima cada PDF. */
  readonly wrongNext?: readonly string[];
}

/** El consumo de cada resumen: compras que empezaron antes, que empiezan y que terminan en el medio. */
function consumos(index: number, options: Options = {}): FixtureConsumo[] {
  const text = (reference: string): string => (options.changeText === true ? `${reference} ${'ABCD'[index] ?? ''}` : reference);
  const list = [
    cuota(text('HELADERA INVENTADA'), '05-06-26', index + 3, 12, 40_000_00, String(100 + index)),
    cuota(text('ZAPATILLAS EJEMPLO'), '10-08-26', index + 1, 6, 10_000_00, String(200 + index)),
    { date: `15-${['08', '09', '10', '11'][index] ?? ''}-26`, reference: 'SUPERMERCADO EJEMPLO', voucher: '7', ars: 1_000_00 + index },
  ];
  // Con el redondeo del banco: la primera cuota tiene un centavo más.
  if (options.rounding === true && index < 3) {
    list.push(cuota('LIBROS EJEMPLO', '12-08-26', index + 1, 3, index === 0 ? 3_333_34 : 3_333_33));
  }
  // Dos compras iguales el mismo día, en cuotas.
  if (index >= 1) for (const voucher of ['31', '32']) list.push(cuota('ENTRADAS EJEMPLO', '20-09-26', index, 3, 5_000_00, voucher));
  return list;
}

function statementAt(index: number, options: Options = {}): GaliciaStatement {
  const dates = [...(DATES[index] ?? [])];
  // El "próximo cierre" del banco no siempre es el cierre real del que sigue.
  if (options.wrongNext !== undefined) dates[4] = options.wrongNext[index] ?? '';
  return parseGaliciaVisa(statementItems({ consumos: consumos(index, options), dates, charges: [], consolidated: [], minimum: null }));
}

/** Lo que hace la pantalla: marca lo que se marca solo, "Ya lo cargué" si hay sugerencia, y crea el resto. */
async function importAt(store: VaultStore, cardId: string, statement: GaliciaStatement): Promise<{ created: number; pending: number }> {
  const s = store.getSnapshot();
  const card = s.cards.find((item) => item.id === cardId) as Card;
  const period = statementPeriodOf(card, statement.dates.closing)?.period as YearMonth;
  const dates = planStatementDates(card, period, statement.dates, s.cardPayments, statement.minimumPayment, s.transactions, s.importRows);
  expect(dates.skipped).toStrictEqual([]);
  const classified = classifyStatement(statement, dates.card, period, s.transactions, s.importRows);
  const decisions: CardStatementDecision[] = classified.auto.map(({ line, transactionId }) => ({ kind: 'match', line, transactionId }));
  const used = new Set(classified.auto.map((item) => item.transactionId));
  for (const { line, purchase } of classified.pending) {
    const taken = new Set([...takenTransactionIds(s.importRows, line), ...used]);
    const match = matchCardCandidates(line, dates.card, period, s.transactions, taken)[0];
    if (match !== undefined) {
      used.add(match.id);
      decisions.push({ kind: 'match', line, transactionId: match.id });
    } else if (purchase !== null) decisions.push({ kind: 'create', line, categoryId });
  }
  expect(decisions).toHaveLength(classified.auto.length + classified.pending.length);
  const result = await store.importCardStatement({ cardId, period, dates: dates.applied, decisions });
  return { created: result.created, pending: classified.pending.length };
}

function permutations(items: readonly number[]): number[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item) => permutations(items.filter((other) => other !== item)).map((rest) => [item, ...rest]));
}

function totals(store: VaultStore, cardId: string, periods: readonly YearMonth[]): number[] {
  const s = store.getSnapshot();
  const card = s.cards.find((item) => item.id === cardId) as Card;
  return periods.map((period) => statementTotals(card, s.transactions, period).ARS);
}

async function run(order: readonly number[], options: Options = {}) {
  const adapter = new MemoryAdapter();
  const store = new VaultStore(adapter, key);
  await store.load();
  const card = await store.createCard({ name: 'Visa', closingDay: 28, dueDay: 9 });
  const done: number[] = [];
  for (const index of order) {
    await importAt(store, card.id, statementAt(index, options));
    done.push(index);
    // Los resúmenes ya cargados dan siempre lo que dice el banco.
    const expected = done.map((i) => statementAt(i, options).total.ars);
    const actual = totals(store, card.id, done.map((i) => PERIODS[i] as YearMonth));
    // Con el redondeo del banco, la app puede diferir en menos de un centavo por cuota.
    if (options.rounding !== true) expect(actual).toStrictEqual(expected);
    else expected.forEach((total, i) => { expect(Math.abs((actual[i] ?? 0) - total)).toBeLessThan(3); });
  }
  return { adapter, store, card };
}

describe('resúmenes viejos, en cualquier orden', () => {
  const orders = permutations([0, 1, 2, 3]);

  it('los 24 órdenes dan los mismos movimientos, y cada resumen da el total del banco', async () => {
    const seen = new Set<string>();
    for (const order of orders) {
      const { store } = await run(order);
      const summary = store
        .getSnapshot()
        .transactions.map((tx) => `${tx.date} ${String(tx.amountMinor)} ${tx.note} ${tx.source.kind === 'card' ? String(tx.source.installments) : ''}`)
        .sort();
      seen.add(summary.join('\n'));
      expect(summary).toHaveLength(8);
    }
    expect([...seen]).toHaveLength(1);
  });

  it('volver a cargar todos no cambia nada, y la bóveda reabre igual', async () => {
    const { adapter, store, card } = await run([3, 1, 0, 2]);
    const before = store.getSnapshot();
    for (const index of [0, 1, 2, 3]) {
      expect(await importAt(store, card.id, statementAt(index))).toStrictEqual({ created: 0, pending: 0 });
    }
    expect(store.getSnapshot().transactions).toStrictEqual(before.transactions);
    const other = new VaultStore(adapter, key);
    await other.load();
    const byId = <T extends { id: string }>(items: readonly T[]): T[] => [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(byId(other.getSnapshot().transactions)).toStrictEqual(byId(store.getSnapshot().transactions));
    expect(byId(other.getSnapshot().importRows)).toStrictEqual(byId(store.getSnapshot().importRows));
  });

  it('si el banco cambia el texto cada mes, "¿Es esta?" encuentra la compra: tampoco se duplica', async () => {
    for (const order of orders) {
      const { store } = await run(order, { changeText: true });
      expect(store.getSnapshot().transactions).toHaveLength(8);
    }
  });

  it('una compra que no se divide justo no se duplica en ningún orden', async () => {
    for (const order of orders) {
      const { store } = await run(order, { rounding: true });
      expect(store.getSnapshot().transactions.filter((tx) => tx.note.includes('LIBROS'))).toHaveLength(1);
    }
  });

  it('un "próximo cierre" que después cambió no mueve de mes lo ya cargado, en ningún orden', async () => {
    for (const wrongNext of [
      ['29-Sep-26', '28-Oct-26', '25-Nov-26', '22-Dic-26'],
      ['02-Oct-26', '30-Oct-26', '27-Nov-26', '24-Dic-26'],
    ]) {
      for (const order of orders) {
        const { store } = await run(order, { wrongNext });
        expect(store.getSnapshot().transactions).toHaveLength(8);
      }
    }
  });

  it('"Volver a pendientes" deshace la cuota que sumó "Ya lo cargué"', async () => {
    const store = new VaultStore(new MemoryAdapter(), key);
    await store.load();
    const card = await store.createCard({ name: 'Visa', closingDay: 28, dueDay: 9 });
    await importAt(store, card.id, statementAt(3));
    const before = store.getSnapshot().transactions;
    // Dos resúmenes para atrás: la marca suma dos cuotas (la de octubre quedó sin cargar).
    const line = statementAt(1).lines.find((item) => item.reference === 'HELADERA INVENTADA');
    const tx = before.find((item) => item.note.includes('HELADERA'));
    if (line === undefined || tx === undefined) throw new Error('Falta un dato del fixture.');
    await store.importCardStatement({
      cardId: card.id,
      period: PERIODS[1] as YearMonth,
      dates: [],
      decisions: [{ kind: 'match', line, transactionId: tx.id }],
    });
    expect(store.getSnapshot().transactions.find((item) => item.id === tx.id)?.amountMinor).toBe(tx.amountMinor + 80_000_00);
    const mark = store.getSnapshot().importRows.find((item) => item.key === line.key);
    await store.unmarkImportRow(mark?.id ?? '');
    expect(store.getSnapshot().transactions).toStrictEqual(before);
  });

  it('"Volver a pendientes" no toca una compra cargada a mano', async () => {
    const store = new VaultStore(new MemoryAdapter(), key);
    await store.load();
    const card = await store.createCard({ name: 'Visa', closingDay: 28, dueDay: 9 });
    const line = statementAt(0).lines.find((item) => item.reference === 'ZAPATILLAS EJEMPLO');
    if (line === undefined) throw new Error('Falta un dato del fixture.');
    const tx = await store.createTransaction({
      date: line.date,
      amountMinor: 60_000_00,
      currency: 'ARS',
      categoryId,
      note: 'Zapatillas',
      source: { kind: 'card', cardId: card.id, installments: 6 },
    });
    await store.importCardStatement({
      cardId: card.id,
      period: PERIODS[0] as YearMonth,
      dates: [],
      decisions: [{ kind: 'match', line, transactionId: tx.id }],
    });
    await store.unmarkImportRow(store.getSnapshot().importRows[0]?.id ?? '');
    expect(store.getSnapshot().transactions).toStrictEqual([tx]);
  });

  it('dos compras del mismo día y comercio con montos distintos no se confunden, aunque cambie el comprobante', async () => {
    const store = new VaultStore(new MemoryAdapter(), key);
    await store.load();
    const card = await store.createCard({ name: 'Visa', closingDay: 28, dueDay: 9 });
    const at = (index: number, list: readonly FixtureConsumo[]): GaliciaStatement =>
      parseGaliciaVisa(statementItems({ consumos: list, dates: DATES[index] ?? [], charges: [], consolidated: [], minimum: null }));
    const tienda = (number: number, ars: number, voucher: string): FixtureConsumo =>
      cuota('TIENDA EJEMPLO', '10-09-26', number, 3, ars, voucher);
    await importAt(store, card.id, at(3, [tienda(3, 5_000_00, '1'), tienda(3, 8_000_00, '2')]));
    await importAt(store, card.id, at(2, [tienda(2, 8_000_00, '3'), tienda(2, 5_000_00, '4')]));
    expect(store.getSnapshot().transactions).toHaveLength(2);
    expect(totals(store, card.id, [PERIODS[2] as YearMonth, PERIODS[3] as YearMonth])).toStrictEqual([13_000_00, 13_000_00]);
    // Una tercera, que en el resumen más nuevo no estaba: se puede cargar.
    const result = await importAt(store, card.id, at(1, [tienda(1, 9_000_00, '5'), tienda(1, 5_000_00, '6'), tienda(1, 8_000_00, '7')]));
    expect(result).toStrictEqual({ created: 1, pending: 1 });
  });

  it('una cuota vieja marcada antes como "Es esta compra", sin sumarla: se suma al volver a abrir el PDF', async () => {
    const adapter = new MemoryAdapter();
    const store = new VaultStore(adapter, key);
    await store.load();
    const card = await store.createCard({ name: 'Visa', closingDay: 28, dueDay: 9 });
    await importAt(store, card.id, statementAt(3));
    const october = statementAt(2);
    const line = october.lines.find((item) => item.reference === 'HELADERA INVENTADA');
    const tx = store.getSnapshot().transactions.find((item) => item.note.includes('HELADERA'));
    if (line === undefined || tx === undefined) throw new Error('Falta un dato del fixture.');
    // Como la guardaba la versión anterior: la marca, sin tocar la compra.
    const before = tx;
    await store.importCardStatement({
      cardId: card.id,
      period: PERIODS[2] as YearMonth,
      dates: [],
      decisions: [{ kind: 'match', line, transactionId: tx.id }],
    });
    await store.updateTransaction(tx.id, before);
    await importAt(store, card.id, october);
    expect(totals(store, card.id, [PERIODS[2] as YearMonth, PERIODS[3] as YearMonth])).toStrictEqual([
      october.total.ars,
      statementAt(3).total.ars,
    ]);
    expect(store.getSnapshot().importRows.filter((mark) => mark.key === line.key)).toHaveLength(1);
  });
});
