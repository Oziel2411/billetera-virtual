import { DecryptionError } from '../crypto';
import * as domain from '../domain';
import type {
  Account,
  AccountInput,
  Budget,
  BudgetInput,
  Card,
  CardDaysInput,
  CardInput,
  CardPayment,
  Category,
  CategoryInput,
  Credit,
  CreditEditInput,
  CreditInput,
  Goal,
  GoalInput,
  GoalMovementInput,
  ImportDecision,
  ImportRow,
  InstallmentEditInput,
  LocalDate,
  MpRow,
  PayInput,
  PaymentInput,
  RecurringRule,
  RuleInput,
  StatementCharge,
  StatementDates,
  StatementLine,
  Transaction,
  TransactionInput,
  YearMonth,
} from '../domain';
import { EncryptedRepo, IntegrityError, newId } from '../storage';
import type { EncryptedRecord, StorageAdapter, WriteOp } from '../storage';
import {
  CardStatementBatchError,
  CorruptDataError,
  ImportBatchError,
  ReadOnlyVaultError,
  UnsupportedDataVersionError,
  VaultOpenedElsewhereError,
} from './errors';
import { LOAD_WAIT_MS } from './vault-lock';
import type { WriteGate } from './vault-lock';

/**
 * 2: tarjetas y compras con tarjeta (F4a). 3: cuotas (F4b). 4: pagos de resumen, `cardPayments` (F4c).
 * 5: filas importadas de Mercado Pago, `importRows` (F9). 6: reglas recurrentes, `recurringRules` (F5).
 * 7: objetivos de ahorro, `goals` (F6). 8: filas importadas de un resumen de tarjeta, `importRows` con
 * `provider: 'galicia-visa'` (R4): una app anterior no conoce ese proveedor. 9: el pago mínimo en las
 * correcciones de un resumen (`card.overrides`, R4b). 10: presupuestos, `budgets` (F10). 11: créditos,
 * `credits`, `creditId` en movimientos y la decisión `credit` en `importRows` (F11).
 */
export const DATA_VERSION = 11;

/** El resultado de pagar o vincular cuotas: el crédito y el gasto, escritos juntos (docs/PLAN-F11.md, D4 y D5). */
export interface CreditPaymentResult {
  readonly credit: Credit;
  readonly transaction: Transaction;
}

/** Lo que se confirma de un período vencido (docs/PLAN-F5.md, decisiones 2 y 3). */
export interface ConfirmOccurrenceInput {
  readonly amountMinor: number;
  /** `YYYY-MM-DD`. Por defecto, la fecha del período. */
  readonly date: string;
  readonly note: string;
}

/** Una decisión sobre filas de un reporte (docs/PLAN-F9.md §3 y §4). */
export type ImportDecisionInput =
  /** Un movimiento nuevo. Con varias filas (rendimientos agrupados), suma los montos y toma la última fecha. */
  | { readonly kind: 'create'; readonly rows: readonly MpRow[]; readonly categoryId: string; readonly note: string }
  /** "Ya lo cargué": la fila es este movimiento cargado a mano. */
  | { readonly kind: 'match'; readonly row: MpRow; readonly transactionId: string }
  /** No se crea nada (transferencias propias, rendimientos que no querés registrar). */
  | { readonly kind: 'ignore'; readonly rows: readonly MpRow[] }
  /** Una compra y su reintegro del mismo archivo. */
  | { readonly kind: 'refunded'; readonly rows: readonly MpRow[] }
  /** "Anular el gasto": el reintegro borra el movimiento de una compra importada antes. */
  | { readonly kind: 'cancel-purchase'; readonly row: MpRow; readonly purchaseMarkId: string };

export interface ImportBatchInput {
  /** La cuenta de los movimientos nuevos. Tiene que estar en ARS. */
  readonly accountId: string;
  readonly decisions: readonly ImportDecisionInput[];
}

export interface ImportBatchResult {
  /** Filas marcadas. */
  readonly rows: number;
  /** Movimientos creados. */
  readonly created: number;
}

/** Una decisión sobre una línea o un cargo de un resumen de tarjeta (docs/PLAN-R4.md §5). */
export type CardStatementDecision =
  /** Una compra nueva: en un pago, en cuotas o "lo que falta" (decisión 6). */
  | { readonly kind: 'create'; readonly line: StatementLine; readonly categoryId: string }
  /** Un interés, el IVA, una percepción u otro cargo: un gasto en pesos con la tarjeta (decisión 9). */
  | { readonly kind: 'charge'; readonly charge: StatementCharge; readonly categoryId: string }
  /**
   * "Ya lo cargué", y las cuotas de una compra que ya está (se marcan solas). Si la cuota es más vieja que las
   * cargadas de "lo que falta", la compra se extiende hacia atrás (R5).
   */
  | { readonly kind: 'match'; readonly line: StatementLine; readonly transactionId: string }
  | { readonly kind: 'ignore'; readonly item: StatementLine | StatementCharge }
  /** "Anular la compra": un crédito borra la compra del mismo monto (decisión 8). */
  | { readonly kind: 'cancel-purchase'; readonly line: StatementLine; readonly transactionId: string };

export interface CardStatementBatchInput {
  readonly cardId: string;
  /** El resumen del PDF en la tarjeta (`statementPeriodOf`). */
  readonly period: YearMonth;
  /** Las fechas del PDF que se aplican (`planStatementDates`), en orden, con el pago mínimo. Vacío si no se aplican. */
  readonly dates: readonly StatementDates[];
  readonly decisions: readonly CardStatementDecision[];
}

function itemOfDecision(decision: CardStatementDecision): StatementLine | StatementCharge {
  switch (decision.kind) {
    case 'create':
    case 'match':
    case 'cancel-purchase':
      return decision.line;
    case 'charge':
      return decision.charge;
    case 'ignore':
      return decision.item;
    default: {
      const _exhaustive: never = decision;
      return _exhaustive;
    }
  }
}

function rowsOfDecision(decision: ImportDecisionInput): readonly MpRow[] {
  switch (decision.kind) {
    case 'create':
    case 'ignore':
    case 'refunded':
      return decision.rows;
    case 'match':
    case 'cancel-purchase':
      return [decision.row];
    default: {
      const _exhaustive: never = decision;
      return _exhaustive;
    }
  }
}

export interface VaultSnapshot {
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
  readonly cards: readonly Card[];
  readonly transactions: readonly Transaction[];
  readonly cardPayments: readonly CardPayment[];
  /** Filas de reportes ya procesadas (F9). El nombre es el de la colección: lo exige el backup. */
  readonly importRows: readonly ImportRow[];
  /** Reglas recurrentes (F5). El nombre es el de la colección: lo exige el backup. */
  readonly recurringRules: readonly RecurringRule[];
  /** Objetivos de ahorro, con sus aportes y retiros (F6). El nombre es el de la colección: lo exige el backup. */
  readonly goals: readonly Goal[];
  /** Presupuestos por categoría (F10). El nombre es el de la colección: lo exige el backup. */
  readonly budgets: readonly Budget[];
  /** Créditos, con sus cuotas y pagos (F11). El nombre es el de la colección: lo exige el backup. */
  readonly credits: readonly Credit[];
  /** Fecha del último backup compartido o descargado (`settings.lastBackupOn`). */
  readonly lastBackupOn: LocalDate | null;
  /** Con cuántos días de anticipación se avisa un vencimiento (F11, `settings.dueNoticeDays`). */
  readonly dueNoticeDays: number;
}

/** El registro `settings` tal como está guardado: con sus claves desconocidas. */
export interface VaultSettings {
  readonly id: string;
  readonly dataVersion: number;
  /** No sube `dataVersion`: una app anterior la conserva sin entenderla. */
  readonly lastBackupOn?: LocalDate;
  /** Días de anticipación de los avisos (F11, D11). Sin él, 5. Tampoco sube `dataVersion`. */
  readonly dueNoticeDays?: number;
}

/** Lo que se exporta en un backup: `settings` y cada colección, desde la memoria. */
export interface VaultExport {
  readonly settings: VaultSettings;
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
  readonly cards: readonly Card[];
  readonly transactions: readonly Transaction[];
  readonly cardPayments: readonly CardPayment[];
  readonly importRows: readonly ImportRow[];
  readonly recurringRules: readonly RecurringRule[];
  readonly goals: readonly Goal[];
  readonly budgets: readonly Budget[];
  readonly credits: readonly Credit[];
}

/** Preserva las claves desconocidas, como los parsers del dominio. `lastBackupOn` y `dueNoticeDays` se validan si están. */
function parseSettings(value: unknown): VaultSettings {
  if (!domain.isRecord(value)) throw new domain.InvalidEntityError('settings', 'root');
  const settings: VaultSettings = {
    ...value,
    id: domain.readString(value, 'settings', 'id'),
    dataVersion: domain.readSafeInt(value, 'settings', 'dataVersion', { min: 1 }),
  };
  if (Object.hasOwn(value, 'dueNoticeDays')) {
    // No se limita a las opciones de hoy: otra versión puede ofrecer otras sin subir `dataVersion`.
    domain.readSafeInt(value, 'settings', 'dueNoticeDays', { min: 1 });
  }
  if (!Object.hasOwn(value, 'lastBackupOn')) return settings;
  const lastBackupOn = value['lastBackupOn'];
  if (typeof lastBackupOn !== 'string' || !domain.isLocalDate(lastBackupOn)) {
    throw new domain.InvalidEntityError('settings', 'lastBackupOn');
  }
  return { ...settings, lastBackupOn };
}

const EMPTY: VaultSnapshot = {
  accounts: [],
  categories: [],
  cards: [],
  transactions: [],
  cardPayments: [],
  importRows: [],
  recurringRules: [],
  goals: [],
  budgets: [],
  credits: [],
  lastBackupOn: null,
  dueNoticeDays: domain.DEFAULT_DUE_NOTICE_DAYS,
};

function replaceById<T extends { readonly id: string }>(items: readonly T[], next: T): T[] {
  return items.map((item) => (item.id === next.id ? next : item));
}

/** Reemplaza por id los que cambiaron. */
function withReplaced<T extends { readonly id: string }>(items: readonly T[], changed: readonly T[]): T[] {
  const byId = new Map(changed.map((item) => [item.id, item]));
  return items.map((item) => byId.get(item.id) ?? item);
}

function removeById<T extends { readonly id: string }>(items: readonly T[], id: string): T[] {
  return items.filter((item) => item.id !== id);
}

function findOrThrow<T extends { readonly id: string }>(items: readonly T[], id: string): T {
  const found = items.find((item) => item.id === id);
  if (found === undefined) throw new domain.ValidationError('not-found');
  return found;
}

/** Errores que significan "este registro está dañado" (falla cerrada). */
function isCorruption(error: unknown): boolean {
  return (
    error instanceof DecryptionError ||
    error instanceof IntegrityError ||
    error instanceof domain.InvalidEntityError
  );
}

export interface VaultStoreOptions {
  /**
   * Modo consulta (docs/PLAN-F8b.md §1.1): ninguna escritura llega al adapter. Todas lanzan
   * `ReadOnlyVaultError`, y `load()` no siembra ni escribe la migración.
   */
  readonly readOnly?: boolean;
  /**
   * Una sola ventana a la vez (revisión de F11b): cada escritura y la lectura inicial corren con el lock de
   * escritura. Sin él, como siempre.
   */
  readonly writeGate?: WriteGate;
}

/**
 * Datos de la bóveda en memoria + persistencia cifrada. No depende de React.
 * Las escrituras se serializan: cada una valida contra el snapshot más reciente.
 */
export class VaultStore {
  private snapshot: VaultSnapshot = EMPTY;
  /** `settings` después de cargar (y de migrar): se exporta con sus claves desconocidas. */
  private settingsRecord: VaultSettings | null = null;
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  private readonly accounts: EncryptedRepo<Account>;
  private readonly categories: EncryptedRepo<Category>;
  private readonly cards: EncryptedRepo<Card>;
  private readonly transactions: EncryptedRepo<Transaction>;
  private readonly cardPayments: EncryptedRepo<CardPayment>;
  private readonly importRows: EncryptedRepo<ImportRow>;
  private readonly recurringRules: EncryptedRepo<RecurringRule>;
  private readonly goals: EncryptedRepo<Goal>;
  private readonly budgets: EncryptedRepo<Budget>;
  private readonly credits: EncryptedRepo<Credit>;
  private readonly settings: EncryptedRepo<VaultSettings>;
  private readonly readOnly: boolean;
  private readonly writeGate: WriteGate | undefined;
  /** Otra ventana se quedó con la billetera: no se escribe más (`revoke`). */
  private revoked = false;
  /** Dentro de `load()`, que ya tiene el lock de escritura: la reparación y la migración no lo piden de nuevo. */
  private loading = false;

  constructor(
    private readonly adapter: StorageAdapter,
    key: CryptoKey,
    options: VaultStoreOptions = {},
  ) {
    this.readOnly = options.readOnly === true;
    this.writeGate = options.writeGate;
    this.accounts = new EncryptedRepo(adapter, key, 'accounts', domain.parseAccount);
    this.categories = new EncryptedRepo(adapter, key, 'categories', domain.parseCategory);
    this.cards = new EncryptedRepo(adapter, key, 'cards', domain.parseCard);
    this.transactions = new EncryptedRepo(adapter, key, 'transactions', domain.parseTransaction);
    this.cardPayments = new EncryptedRepo(adapter, key, 'cardPayments', domain.parsePayment);
    this.importRows = new EncryptedRepo(adapter, key, 'importRows', domain.parseImportRow);
    this.recurringRules = new EncryptedRepo(adapter, key, 'recurringRules', domain.parseRule);
    this.goals = new EncryptedRepo(adapter, key, 'goals', domain.parseGoal);
    this.budgets = new EncryptedRepo(adapter, key, 'budgets', domain.parseBudget);
    this.credits = new EncryptedRepo(adapter, key, 'credits', domain.parseCredit);
    this.settings = new EncryptedRepo(adapter, key, 'settings', parseSettings);
  }

  /** Arrow properties: se pasan sueltas a `useSyncExternalStore`. */
  readonly getSnapshot = (): VaultSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Siembra si falta el marcador `settings` y descifra todo a memoria. Falla cerrada.
   * En solo lectura no siembra (sin `settings`, `CorruptDataError`) y migra solo en memoria.
   */
  async load(): Promise<void> {
    const gate = this.writeGate;
    if (gate === undefined || this.readOnly) return this.loadNow();
    // Si la ventana anterior está escribiendo, espera a que termine (con tope): así lee un estado completo.
    return gate(async () => {
      this.loading = true;
      try {
        await this.loadNow();
      } finally {
        this.loading = false;
      }
    }, LOAD_WAIT_MS);
  }

  /**
   * Otra ventana se quedó con la billetera: desde ahora ninguna escritura llega al adapter
   * (`VaultOpenedElsewhereError`). Espera a que termine la que estaba en curso.
   */
  revoke(): Promise<void> {
    this.revoked = true;
    return this.whenIdle();
  }

  private async loadNow(): Promise<void> {
    if (!this.readOnly) await this.seedIfNeeded();

    // Todos los registros en una sola lectura (una transacción), y recién después se descifra: otra ventana que
    // escriba en el medio no deja la mitad de una colección vieja y la otra nueva.
    const byStore = new Map<string, EncryptedRecord[]>();
    for (const record of await this.adapter.getAllRecords()) {
      const group = byStore.get(record.store);
      if (group === undefined) byStore.set(record.store, [record]);
      else group.push(record);
    }

    let settings: VaultSettings | undefined;
    try {
      const record = byStore.get('settings')?.find((item) => item.id === domain.SETTINGS_ID);
      settings = record === undefined ? undefined : (await this.settings.openAll([record]))[0];
    } catch (error) {
      throw isCorruption(error) ? new CorruptDataError('settings') : error;
    }
    if (settings === undefined) throw new CorruptDataError('settings');
    // Antes de validar el resto: datos de una versión nueva pueden no pasar los parsers actuales.
    if (settings.dataVersion > DATA_VERSION) throw new UnsupportedDataVersionError();

    const accounts = await this.loadAll('accounts', this.accounts, byStore);
    const categories = await this.loadAll('categories', this.categories, byStore);
    const cards = await this.loadAll('cards', this.cards, byStore);
    let transactions = await this.loadAll('transactions', this.transactions, byStore);
    const cardPayments = await this.loadAll('cardPayments', this.cardPayments, byStore);
    // Invariante: no hay pagos de resumen en una bóveda anterior a la versión 4 (F4c).
    if (settings.dataVersion < 4 && cardPayments.length > 0) throw new CorruptDataError('cardPayments');
    let importRows = await this.loadAll('importRows', this.importRows, byStore);
    // Invariante: no hay filas importadas en una bóveda anterior a la versión 5 (F9).
    if (settings.dataVersion < 5 && importRows.length > 0) throw new CorruptDataError('importRows');
    const recurringRules = await this.loadAll('recurringRules', this.recurringRules, byStore);
    // Invariante: no hay reglas recurrentes en una bóveda anterior a la versión 6 (F5).
    if (settings.dataVersion < 6 && recurringRules.length > 0) throw new CorruptDataError('recurringRules');
    const goals = await this.loadAll('goals', this.goals, byStore);
    // Invariante: no hay objetivos en una bóveda anterior a la versión 7 (F6).
    if (settings.dataVersion < 7 && goals.length > 0) throw new CorruptDataError('goals');
    // Invariante: no hay filas de un resumen de tarjeta en una bóveda anterior a la versión 8 (R4).
    if (settings.dataVersion < 8 && importRows.some((mark) => mark.provider !== 'mercadopago')) {
      throw new CorruptDataError('importRows');
    }
    // Invariante: no hay pagos mínimos guardados en una bóveda anterior a la versión 9 (R4b).
    if (settings.dataVersion < 9 && cards.some((card) => domain.hasMinimumPayment(card))) {
      throw new CorruptDataError('cards');
    }
    const budgets = await this.loadAll('budgets', this.budgets, byStore);
    // Invariante: no hay presupuestos en una bóveda anterior a la versión 10 (F10).
    if (settings.dataVersion < 10 && budgets.length > 0) throw new CorruptDataError('budgets');
    let credits = await this.loadAll('credits', this.credits, byStore);
    // Invariantes de la versión 11 (F11): créditos, su marca en los movimientos y la decisión `credit`.
    if (settings.dataVersion < 11) {
      if (credits.length > 0) throw new CorruptDataError('credits');
      if (transactions.some((tx) => tx.creditId !== undefined)) throw new CorruptDataError('transactions');
      if (importRows.some((mark) => mark.decision === 'credit')) throw new CorruptDataError('importRows');
    }
    // Los enlaces a medias (por ejemplo, dos ventanas abiertas) se reparan en vez de dejar la bóveda sin abrir. La
    // forma de cada registro ya se validó con su parser: lo que tiene forma inválida se sigue rechazando.
    const repair = domain.repairCreditLinks(credits, transactions, importRows);
    if (
      repair.changedCredits.length > 0 ||
      repair.changedTransactions.length > 0 ||
      repair.removedImportRowIds.length > 0
    ) {
      // En solo lectura la reparación vale solo en memoria. Al restaurar, `load()` corre sobre la memoria del
      // staging: lo restaurado ya queda reparado.
      if (!this.readOnly) {
        await this.persist([
          ...(await Promise.all(repair.changedCredits.map((credit) => this.credits.preparePut(credit)))),
          ...(await Promise.all(repair.changedTransactions.map((tx) => this.transactions.preparePut(tx)))),
          ...repair.removedImportRowIds.map((id) => this.importRows.prepareDelete(id)),
        ]);
      }
      credits = [...repair.credits];
      transactions = [...repair.transactions];
      importRows = [...repair.importRows];
    }

    // Migración a la versión actual. Va después de cargar y validar todo y antes de emitir: ninguna
    // escritura de tarjetas puede ocurrir mientras `settings.dataVersion` siga siendo el viejo.
    // Si falla, `load()` lanza y no se escribió nada de la versión nueva.
    if (settings.dataVersion < DATA_VERSION) {
      const migrated: VaultSettings = { ...settings, dataVersion: DATA_VERSION };
      // En solo lectura, la versión nueva queda solo en memoria: el adapter no se toca.
      if (!this.readOnly) await this.persist([await this.settings.preparePut(migrated)]);
      settings = migrated;
    }

    this.settingsRecord = settings;
    this.snapshot = {
      accounts,
      categories,
      cards,
      transactions,
      cardPayments,
      importRows,
      recurringRules,
      goals,
      budgets,
      credits,
      lastBackupOn: settings.lastBackupOn ?? null,
      dueNoticeDays: settings.dueNoticeDays ?? domain.DEFAULT_DUE_NOTICE_DAYS,
    };
    this.emit();
  }

  /**
   * Los datos para un backup, desde la memoria. Entra en la cola de escrituras: ve el estado
   * posterior a cualquier escritura pendiente. La memoria coincide con el disco porque el snapshot
   * cambia recién después de confirmar cada transacción.
   */
  exportData(): Promise<VaultExport> {
    return this.enqueueRead(() => {
      const settings = this.settingsRecord;
      if (settings === null) return Promise.reject(new Error('La bóveda no está cargada.'));
      const {
        accounts,
        categories,
        cards,
        transactions,
        cardPayments,
        importRows,
        recurringRules,
        goals,
        budgets,
        credits,
      } = this.snapshot;
      return Promise.resolve({
        settings,
        accounts,
        categories,
        cards,
        transactions,
        cardPayments,
        importRows,
        recurringRules,
        goals,
        budgets,
        credits,
      });
    });
  }

  /** Guarda `lastBackupOn` = hoy (`now` en Buenos Aires). No cambia `dataVersion`. */
  markBackup(now: Date): Promise<void> {
    return this.markBackupOn(domain.todayIn(now));
  }

  /** Guarda `lastBackupOn` = `date`. Al restaurar, es el día en que se exportó el backup. */
  /**
   * Borra `lastBackupOn`: el aviso de backup queda vencido. Lo usa el cambio de frase, porque los
   * backups anteriores se abren con la frase vieja (docs/PLAN-R2cd.md, decisión 2).
   */
  clearBackupMark(): Promise<void> {
    return this.enqueue(async () => {
      const current = this.settingsRecord;
      if (current === null) throw new Error('La bóveda no está cargada.');
      const next: VaultSettings = Object.fromEntries(
        Object.entries(current).filter(([name]) => name !== 'lastBackupOn'),
      ) as VaultSettings;
      const op = await this.settings.preparePut(next);
      await this.commit([op], (snapshot) => ({ ...snapshot, lastBackupOn: null }));
      this.settingsRecord = next;
    });
  }

  markBackupOn(lastBackupOn: LocalDate): Promise<void> {
    return this.enqueue(async () => {
      const current = this.settingsRecord;
      if (current === null) throw new Error('La bóveda no está cargada.');
      const next: VaultSettings = { ...current, lastBackupOn };
      const op = await this.settings.preparePut(next);
      await this.commit([op], (s) => ({ ...s, lastBackupOn }));
      this.settingsRecord = next;
    });
  }

  /** Guarda con cuántos días de anticipación se avisa (docs/PLAN-F11.md, D11). No cambia `dataVersion`. */
  setDueNoticeDays(dueNoticeDays: number): Promise<void> {
    return this.enqueue(async () => {
      if (!domain.DUE_NOTICE_OPTIONS.some((option) => option === dueNoticeDays)) {
        throw new RangeError('Días de anticipación fuera de las opciones.');
      }
      const current = this.settingsRecord;
      if (current === null) throw new Error('La bóveda no está cargada.');
      const next: VaultSettings = { ...current, dueNoticeDays };
      const op = await this.settings.preparePut(next);
      await this.commit([op], (s) => ({ ...s, dueNoticeDays }));
      this.settingsRecord = next;
    });
  }

  /** Se resuelve cuando terminan las escrituras ya encoladas (falle o no cada una). */
  whenIdle(): Promise<void> {
    return this.enqueueRead(() => Promise.resolve()).catch(() => undefined);
  }

  createAccount(input: AccountInput): Promise<Account> {
    return this.enqueue(async () => {
      const account = domain.createAccount(newId(), input, this.snapshot.accounts);
      const op = await this.accounts.preparePut(account);
      await this.commit([op], (s) => ({ ...s, accounts: [...s.accounts, account] }));
      return account;
    });
  }

  renameAccount(id: string, name: string): Promise<Account> {
    return this.enqueue(async () => {
      const account = domain.renameAccount(
        findOrThrow(this.snapshot.accounts, id),
        name,
        this.snapshot.accounts,
      );
      const op = await this.accounts.preparePut(account);
      await this.commit([op], (s) => ({ ...s, accounts: replaceById(s.accounts, account) }));
      return account;
    });
  }

  archiveAccount(id: string): Promise<Account> {
    return this.enqueue(async () => {
      const account = domain.archiveAccount(findOrThrow(this.snapshot.accounts, id));
      const op = await this.accounts.preparePut(account);
      await this.commit([op], (s) => ({ ...s, accounts: replaceById(s.accounts, account) }));
      return account;
    });
  }

  deleteAccount(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.accounts, id);
      domain.assertCanDeleteAccount(id, this.snapshot.transactions, this.snapshot.recurringRules);
      await this.commit([this.accounts.prepareDelete(id)], (s) => ({
        ...s,
        accounts: removeById(s.accounts, id),
      }));
    });
  }

  createCard(input: CardInput): Promise<Card> {
    return this.enqueue(async () => {
      const card = domain.createCard(newId(), input, this.snapshot.cards);
      const op = await this.cards.preparePut(card);
      await this.commit([op], (s) => ({ ...s, cards: [...s.cards, card] }));
      return card;
    });
  }

  renameCard(id: string, name: string): Promise<Card> {
    return this.enqueue(async () => {
      const card = domain.renameCard(findOrThrow(this.snapshot.cards, id), name, this.snapshot.cards);
      return this.saveCard(card);
    });
  }

  /** Cambia los días aproximados; los resúmenes ya cerrados con compras conservan sus fechas. `now` fija "hoy". */
  setCardDays(id: string, input: CardDaysInput, now: Date): Promise<Card> {
    return this.enqueue(async () => {
      const card = domain.setCardDays(
        findOrThrow(this.snapshot.cards, id),
        input,
        this.snapshot.transactions,
        domain.todayIn(now),
        this.snapshot.cardPayments,
      );
      return this.saveCard(card);
    });
  }

  archiveCard(id: string): Promise<Card> {
    return this.enqueue(async () => {
      return this.saveCard(domain.archiveCard(findOrThrow(this.snapshot.cards, id)));
    });
  }

  deleteCard(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.cards, id);
      domain.assertCanDeleteCard(
        id,
        this.snapshot.transactions,
        this.snapshot.cardPayments,
        this.snapshot.recurringRules,
      );
      await this.commit([this.cards.prepareDelete(id)], (s) => ({
        ...s,
        cards: removeById(s.cards, id),
      }));
    });
  }

  setStatementDates(cardId: string, period: YearMonth, closing: string, due: string): Promise<Card> {
    return this.enqueue(async () => {
      const card = domain.setStatementDates(
        findOrThrow(this.snapshot.cards, cardId),
        period,
        closing,
        due,
        this.snapshot.cardPayments,
      );
      return this.saveCard(card);
    });
  }

  clearStatementDates(cardId: string, period: YearMonth): Promise<Card> {
    return this.enqueue(async () => {
      const card = domain.clearStatementDates(
        findOrThrow(this.snapshot.cards, cardId),
        period,
        this.snapshot.cardPayments,
      );
      return this.saveCard(card);
    });
  }

  /** Registra un pago de resumen. No se edita: se borra y se carga de nuevo. */
  createPayment(input: PaymentInput): Promise<CardPayment> {
    return this.enqueue(async () => {
      const payment = domain.createPayment(newId(), input, this.snapshot.cards);
      const op = await this.cardPayments.preparePut(payment);
      await this.commit([op], (s) => ({ ...s, cardPayments: [...s.cardPayments, payment] }));
      return payment;
    });
  }

  deletePayment(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.cardPayments, id);
      await this.commit([this.cardPayments.prepareDelete(id)], (s) => ({
        ...s,
        cardPayments: removeById(s.cardPayments, id),
      }));
    });
  }

  createCategory(input: CategoryInput): Promise<Category> {
    return this.enqueue(async () => {
      const category = domain.createCategory(newId(), input, this.snapshot.categories);
      const op = await this.categories.preparePut(category);
      await this.commit([op], (s) => ({ ...s, categories: [...s.categories, category] }));
      return category;
    });
  }

  renameCategory(id: string, name: string): Promise<Category> {
    return this.enqueue(async () => {
      const category = domain.renameCategory(
        findOrThrow(this.snapshot.categories, id),
        name,
        this.snapshot.categories,
      );
      const op = await this.categories.preparePut(category);
      await this.commit([op], (s) => ({ ...s, categories: replaceById(s.categories, category) }));
      return category;
    });
  }

  archiveCategory(id: string): Promise<Category> {
    return this.enqueue(async () => {
      const category = domain.archiveCategory(findOrThrow(this.snapshot.categories, id));
      const op = await this.categories.preparePut(category);
      await this.commit([op], (s) => ({ ...s, categories: replaceById(s.categories, category) }));
      return category;
    });
  }

  deleteCategory(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.categories, id);
      domain.assertCanDeleteCategory(
        id,
        this.snapshot.transactions,
        this.snapshot.recurringRules,
        this.snapshot.budgets,
        this.snapshot.credits,
      );
      await this.commit([this.categories.prepareDelete(id)], (s) => ({
        ...s,
        categories: removeById(s.categories, id),
      }));
    });
  }

  createTransaction(input: TransactionInput): Promise<Transaction> {
    return this.enqueue(async () => {
      const tx = domain.createTransaction(newId(), input, this.snapshot);
      const op = await this.transactions.preparePut(tx);
      await this.commit([op], (s) => ({ ...s, transactions: [...s.transactions, tx] }));
      return tx;
    });
  }

  updateTransaction(id: string, input: TransactionInput): Promise<Transaction> {
    return this.enqueue(async () => {
      const tx = domain.updateTransaction(
        findOrThrow(this.snapshot.transactions, id),
        input,
        this.snapshot,
      );
      const op = await this.transactions.preparePut(tx);
      await this.commit([op], (s) => ({ ...s, transactions: replaceById(s.transactions, tx) }));
      return tx;
    });
  }

  /**
   * Borra el movimiento y, en la misma transacción, las marcas de filas importadas vinculadas a él:
   * esas filas vuelven a pendientes la próxima vez que se abra el reporte (docs/PLAN-F9.md, decisión 6).
   * Si pagaba cuotas de un crédito, esas cuotas vuelven a sin pagar (docs/PLAN-F11.md, D6).
   */
  deleteTransaction(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.transactions, id);
      await this.commit(await this.deleteTransactionOps(id), (s) => this.withoutTransaction(s, id));
    });
  }

  /**
   * Guarda un lote de decisiones sobre filas de un reporte, todo o nada (docs/PLAN-F9.md §4). Valida
   * cada decisión contra el snapshot actual; si una falla, lanza `ImportBatchError` con su fila y no
   * escribe nada.
   */
  importBatch(input: ImportBatchInput): Promise<ImportBatchResult> {
    return this.enqueue(async () => {
      const s = this.snapshot;
      const usedKeys = new Set(s.importRows.map((mark) => mark.key));
      const linked = domain.linkedTransactionIds(s.importRows);
      const newTransactions: Transaction[] = [];
      const deletedTransactionIds = new Set<string>();
      const newMarks: ImportRow[] = [];
      const replacedMarks = new Map<string, ImportRow>();
      let rowCount = 0;

      const claim = (row: MpRow): void => {
        if (usedKeys.has(row.key)) throw new domain.ValidationError('already-imported');
        usedKeys.add(row.key);
        rowCount++;
      };
      const mark = (row: MpRow, decision: ImportDecision, transactionId?: string): void => {
        const base = { id: newId(), provider: 'mercadopago' as const, key: row.key, decision };
        newMarks.push(transactionId === undefined ? base : { ...base, transactionId });
      };

      for (const decision of input.decisions) {
        const rows = rowsOfDecision(decision);
        const first = rows[0];
        if (first === undefined) continue;
        try {
          // Una compra con Mercado Crédito no es un ingreso (docs/PLAN-F11.md, D9): ni con categoría ni vinculada.
          if ((decision.kind === 'create' || decision.kind === 'match') && rows.some((row) => domain.isConsumerCredit(row))) {
            throw new domain.ValidationError('invalid-credit');
          }
          switch (decision.kind) {
            case 'create': {
              const direction = first.direction;
              if (rows.some((row) => row.direction !== direction)) throw new domain.ValidationError('invalid-amount');
              const category = s.categories.find((item) => item.id === decision.categoryId);
              const expectedKind = direction === 'out' ? 'expense' : 'income';
              if (category === undefined || category.kind !== expectedKind) {
                throw new domain.ValidationError('unknown-category');
              }
              let amountMinor = 0;
              let date = first.date;
              for (const row of rows) {
                amountMinor += row.amountMinor;
                if (domain.compareDates(row.date, date) > 0) date = row.date;
              }
              const txInput: TransactionInput = {
                date,
                amountMinor,
                currency: 'ARS',
                categoryId: decision.categoryId,
                source: { kind: 'account', accountId: input.accountId },
                note: decision.note,
              };
              const tx = domain.createTransaction(newId(), txInput, s);
              for (const row of rows) claim(row);
              newTransactions.push(tx);
              for (const row of rows) mark(row, 'imported', tx.id);
              break;
            }
            case 'match': {
              claim(decision.row);
              const tx = s.transactions.find((item) => item.id === decision.transactionId);
              if (tx === undefined) throw new domain.ValidationError('not-found');
              if (linked.has(tx.id)) throw new domain.ValidationError('already-imported');
              linked.add(tx.id);
              mark(decision.row, 'matched', tx.id);
              break;
            }
            case 'ignore':
            case 'refunded': {
              for (const row of rows) {
                claim(row);
                mark(row, decision.kind === 'ignore' ? 'ignored' : 'refunded');
              }
              break;
            }
            case 'cancel-purchase': {
              claim(decision.row);
              const purchase = s.importRows.find((item) => item.id === decision.purchaseMarkId);
              if (purchase === undefined || purchase.decision !== 'imported' || !domain.isLinked(purchase)) {
                throw new domain.ValidationError('not-found');
              }
              const txId = purchase.transactionId;
              if (deletedTransactionIds.has(txId)) throw new domain.ValidationError('already-imported');
              const purchaseTx = s.transactions.find((item) => item.id === txId);
              if (purchaseTx === undefined) throw new domain.ValidationError('not-found');
              // Solo un reintegro total anula: con otro monto (parcial, o la compra editada) se carga como ingreso.
              if (purchaseTx.amountMinor !== decision.row.amountMinor) throw new domain.ValidationError('invalid-amount');
              deletedTransactionIds.add(txId);
              // Las marcas de ese movimiento pasan a "anulada": sin movimiento, y no vuelven a pendientes.
              for (const linkedMark of s.importRows) {
                if (!domain.isLinked(linkedMark) || linkedMark.transactionId !== txId) continue;
                // Sin `transactionId` y conservando las claves desconocidas, como `clearBackupMark`.
                const rest = Object.fromEntries(
                  Object.entries(linkedMark).filter(([name]) => name !== 'transactionId'),
                ) as Omit<ImportRow, 'transactionId'>;
                replacedMarks.set(linkedMark.id, { ...rest, decision: 'refunded' });
              }
              mark(decision.row, 'refunded');
              break;
            }
            default: {
              const _exhaustive: never = decision;
              return _exhaustive;
            }
          }
        } catch (error) {
          if (error instanceof domain.ValidationError) throw new ImportBatchError(error, first);
          throw error;
        }
      }

      const unpaidCredits = this.creditsUnpaidBy(deletedTransactionIds);
      const ops: WriteOp[] = [
        ...(await Promise.all(newTransactions.map((tx) => this.transactions.preparePut(tx)))),
        ...[...deletedTransactionIds].map((txId) => this.transactions.prepareDelete(txId)),
        ...(await Promise.all([...replacedMarks.values(), ...newMarks].map((item) => this.importRows.preparePut(item)))),
        // Un gasto anulado que pagaba cuotas: esas cuotas vuelven a sin pagar en la misma escritura (F11).
        ...(await Promise.all(unpaidCredits.map((credit) => this.credits.preparePut(credit)))),
      ];
      if (ops.length > 0) {
        await this.commit(ops, (current) => ({
          ...current,
          credits: withReplaced(current.credits, unpaidCredits),
          transactions: [
            ...current.transactions.filter((tx) => !deletedTransactionIds.has(tx.id)),
            ...newTransactions,
          ],
          importRows: [
            ...current.importRows.map((item) => replacedMarks.get(item.id) ?? item),
            ...newMarks,
          ],
        }));
      }
      return { rows: rowCount, created: newTransactions.length };
    });
  }

  /**
   * "Volver a pendientes": borra la marca de una fila resuelta con "Ya lo cargué" o "Ignorar". El
   * movimiento cargado a mano queda. Una fila importada o anulada da `in-use`: para esas se borra el
   * movimiento (docs/PLAN-F9.md §3).
   */
  unmarkImportRow(id: string): Promise<void> {
    return this.enqueue(async () => {
      const current = findOrThrow(this.snapshot.importRows, id);
      // `credit` (F11, D9) se desmarca como "Ya lo cargué": el crédito queda.
      if (current.decision !== 'matched' && current.decision !== 'ignored' && current.decision !== 'credit') {
        throw new domain.ValidationError('in-use');
      }
      // Si esa marca le había sumado cuotas a la compra (R5), se le sacan en la misma escritura.
      const { transactions, cards, importRows } = this.snapshot;
      const tx = transactions.find((item) => item.id === current.transactionId);
      const source = tx?.source;
      const card = source?.kind === 'card' ? cards.find((item) => item.id === source.cardId) : undefined;
      const shorter =
        tx === undefined || card === undefined ? null : domain.shrinkPurchase(current, card, tx, importRows);
      await this.commit(
        [
          this.importRows.prepareDelete(id),
          ...(shorter === null ? [] : [await this.transactions.preparePut(shorter)]),
        ],
        (s) => ({
          ...s,
          transactions: shorter === null ? s.transactions : replaceById(s.transactions, shorter),
          importRows: removeById(s.importRows, id),
        }),
      );
    });
  }

  /**
   * Guarda un lote de un resumen de tarjeta, todo o nada (docs/PLAN-R4.md §5): las fechas del PDF en la
   * tarjeta, las compras, los cargos y las marcas, en una sola transacción. Si una decisión no es
   * válida, lanza `CardStatementBatchError` con su línea y no escribe nada.
   */
  importCardStatement(input: CardStatementBatchInput): Promise<ImportBatchResult> {
    return this.enqueue(async () => {
      const s = this.snapshot;
      const original = s.cards.find((card) => card.id === input.cardId);
      if (original === undefined) throw new domain.ValidationError('unknown-card');
      if (original.archived) throw new domain.ValidationError('archived-card');

      // 1. Las fechas del PDF, en memoria: las compras nuevas se ubican con la tarjeta corregida.
      let card = original;
      for (const dates of input.dates) {
        card = domain.setStatementDates(card, dates.period, dates.closing, dates.due, s.cardPayments, dates);
      }
      const ctx = { ...s, cards: replaceById(s.cards, card) };

      const usedKeys = new Set(s.importRows.map((mark) => mark.key));
      const txById = new Map(s.transactions.map((tx) => [tx.id, tx]));
      const newTransactions: Transaction[] = [];
      const deletedTransactionIds = new Set<string>();
      const newMarks: ImportRow[] = [];
      const replacedMarks = new Map<string, ImportRow>();
      /** Movimientos vinculados en este lote. */
      const linkedInBatch = new Set<string>();
      /** Compras que cambian: las que siguen a un cierre corregido, y a las que se les suman cuotas viejas (R5). */
      const extended = new Map<string, Transaction>();
      for (const tx of domain.redateImported(original, card, s.transactions, s.importRows)) {
        extended.set(tx.id, tx);
        txById.set(tx.id, tx);
      }
      let rowCount = 0;

      const claim = (key: string): void => {
        if (usedKeys.has(key)) throw new domain.ValidationError('already-imported');
        usedKeys.add(key);
        rowCount++;
      };
      const mark = (key: string, decision: ImportDecision, transactionId?: string): void => {
        const base = { id: newId(), provider: domain.STATEMENT_PROVIDER, key, decision };
        newMarks.push(transactionId === undefined ? base : { ...base, transactionId });
      };
      const expenseCategory = (categoryId: string): void => {
        const category = s.categories.find((item) => item.id === categoryId);
        if (category === undefined || category.kind !== 'expense') throw new domain.ValidationError('unknown-category');
      };
      /** Un movimiento vinculado a otra cosa que no sea otra cuota de la misma compra. */
      const takenByOther = (txId: string, line: StatementLine): boolean =>
        domain.takenTransactionIds([...s.importRows, ...newMarks], line).has(txId);

      for (const decision of input.decisions) {
        const item = itemOfDecision(decision);
        try {
          switch (decision.kind) {
            case 'create': {
              const line = decision.line;
              claim(line.key);
              expenseCategory(decision.categoryId);
              // Una compra se crea una sola vez (decisión 6): ni si ya está, ni dos veces en el lote.
              const existing = domain.planTransactionFor(line, [...s.importRows, ...newMarks], [
                ...s.transactions.filter((tx) => !deletedTransactionIds.has(tx.id)),
                ...newTransactions,
              ]);
              if (existing !== null) throw new domain.ValidationError('already-imported');
              const purchase = domain.purchaseFor(line, card, input.period);
              if (purchase === null) throw new domain.ValidationError('invalid-amount');
              const tx = domain.createTransaction(
                newId(),
                {
                  date: purchase.date,
                  amountMinor: purchase.amountMinor,
                  currency: line.currency,
                  categoryId: decision.categoryId,
                  source: { kind: 'card', cardId: card.id, installments: purchase.installments },
                  note: purchase.note,
                },
                ctx,
              );
              newTransactions.push(tx);
              linkedInBatch.add(tx.id);
              mark(line.key, 'imported', tx.id);
              break;
            }
            case 'charge': {
              const charge = decision.charge;
              claim(charge.key);
              expenseCategory(decision.categoryId);
              if (charge.credit) throw new domain.ValidationError('invalid-amount');
              const date = domain.chargeDateOf(card, input.period);
              if (date === null) throw new domain.ValidationError('invalid-date');
              const tx = domain.createTransaction(
                newId(),
                {
                  date,
                  amountMinor: charge.amountMinor,
                  currency: charge.currency,
                  categoryId: decision.categoryId,
                  source: { kind: 'card', cardId: card.id, installments: 1 },
                  note: domain.chargeNote(charge),
                },
                ctx,
              );
              newTransactions.push(tx);
              linkedInBatch.add(tx.id);
              mark(charge.key, 'imported', tx.id);
              break;
            }
            case 'match': {
              const line = decision.line;
              const tx = txById.get(decision.transactionId);
              if (tx === undefined || deletedTransactionIds.has(tx.id)) throw new domain.ValidationError('not-found');
              if (tx.source.kind !== 'card' || tx.source.cardId !== card.id || tx.currency !== line.currency) {
                throw new domain.ValidationError('invalid-amount');
              }
              // Una cuota más vieja que las cargadas: la compra se extiende, no se crea otra (R5).
              const longer = domain.extendPurchase(line, card, tx, input.period);
              const marked = s.importRows.some(
                (row) => row.key === line.key && row.decision === 'matched' && row.transactionId === tx.id,
              );
              if (longer === null || !marked) claim(line.key);
              else rowCount++;
              if (takenByOther(tx.id, line) && !marked) throw new domain.ValidationError('already-imported');
              linkedInBatch.add(tx.id);
              if (longer !== null) {
                extended.set(tx.id, longer);
                txById.set(tx.id, longer);
              }
              if (!marked) mark(line.key, 'matched', tx.id);
              break;
            }
            case 'ignore': {
              claim(decision.item.key);
              mark(decision.item.key, 'ignored');
              break;
            }
            case 'cancel-purchase': {
              const line = decision.line;
              claim(line.key);
              if (!line.credit) throw new domain.ValidationError('invalid-amount');
              const tx = txById.get(decision.transactionId);
              if (tx === undefined || deletedTransactionIds.has(tx.id)) throw new domain.ValidationError('not-found');
              if (
                tx.source.kind !== 'card' ||
                tx.source.cardId !== card.id ||
                tx.currency !== line.currency ||
                tx.amountMinor !== line.amountMinor
              ) {
                throw new domain.ValidationError('invalid-amount');
              }
              if (linkedInBatch.has(tx.id)) throw new domain.ValidationError('already-imported');
              deletedTransactionIds.add(tx.id);
              // Las marcas de esa compra pasan a "anulada", sin movimiento, como en F9.
              for (const linkedMark of s.importRows) {
                if (!domain.isLinked(linkedMark) || linkedMark.transactionId !== tx.id) continue;
                const rest = Object.fromEntries(
                  Object.entries(linkedMark).filter(([name]) => name !== 'transactionId'),
                ) as Omit<ImportRow, 'transactionId'>;
                replacedMarks.set(linkedMark.id, { ...rest, decision: 'refunded' });
              }
              mark(line.key, 'refunded');
              break;
            }
            default: {
              const _exhaustive: never = decision;
              return _exhaustive;
            }
          }
        } catch (error) {
          if (error instanceof domain.ValidationError) throw new CardStatementBatchError(error, item);
          throw error;
        }
      }

      const cardChanged = card !== original;
      const unpaidCredits = this.creditsUnpaidBy(deletedTransactionIds);
      const ops: WriteOp[] = [
        ...(cardChanged ? [await this.cards.preparePut(card)] : []),
        ...(await Promise.all([...extended.values(), ...newTransactions].map((tx) => this.transactions.preparePut(tx)))),
        ...[...deletedTransactionIds].map((txId) => this.transactions.prepareDelete(txId)),
        ...(await Promise.all([...replacedMarks.values(), ...newMarks].map((item) => this.importRows.preparePut(item)))),
        // Un gasto anulado que pagaba cuotas: esas cuotas vuelven a sin pagar en la misma escritura (F11).
        ...(await Promise.all(unpaidCredits.map((credit) => this.credits.preparePut(credit)))),
      ];
      if (ops.length > 0) {
        await this.commit(ops, (current) => ({
          ...current,
          credits: withReplaced(current.credits, unpaidCredits),
          cards: cardChanged ? replaceById(current.cards, card) : current.cards,
          transactions: [
            ...current.transactions
              .filter((tx) => !deletedTransactionIds.has(tx.id))
              .map((tx) => extended.get(tx.id) ?? tx),
            ...newTransactions,
          ],
          importRows: [
            ...current.importRows.map((item) => replacedMarks.get(item.id) ?? item),
            ...newMarks,
          ],
        }));
      }
      return { rows: rowCount, created: newTransactions.length };
    });
  }

  /** Una regla nueva (docs/PLAN-F5.md). `now` fija "hoy" para el tope de "Desde". */
  createRule(input: RuleInput, now: Date): Promise<RecurringRule> {
    return this.enqueue(async () => {
      const rule = domain.createRule(newId(), input, this.snapshot, domain.todayIn(now));
      const op = await this.recurringRules.preparePut(rule);
      await this.commit([op], (s) => ({ ...s, recurringRules: [...s.recurringRules, rule] }));
      return rule;
    });
  }

  /** Cambia solo lo que viene: los movimientos ya cargados no se tocan (decisión 6). */
  updateRule(id: string, input: RuleInput, now: Date): Promise<RecurringRule> {
    return this.enqueue(async () => {
      const rule = domain.updateRule(
        findOrThrow(this.snapshot.recurringRules, id),
        input,
        this.snapshot,
        domain.todayIn(now),
      );
      return this.saveRule(rule);
    });
  }

  pauseRule(id: string): Promise<RecurringRule> {
    return this.enqueue(async () => this.saveRule(domain.pauseRule(findOrThrow(this.snapshot.recurringRules, id))));
  }

  /** Al reanudar no se proponen los períodos de la pausa. */
  resumeRule(id: string, now: Date): Promise<RecurringRule> {
    return this.enqueue(async () =>
      this.saveRule(domain.resumeRule(findOrThrow(this.snapshot.recurringRules, id), domain.todayIn(now))),
    );
  }

  /** Borra la regla. Sus movimientos quedan como movimientos comunes (decisión 6). */
  deleteRule(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.recurringRules, id);
      await this.commit([this.recurringRules.prepareDelete(id)], (s) => ({
        ...s,
        recurringRules: removeById(s.recurringRules, id),
      }));
    });
  }

  /**
   * Confirma un período vencido: en una sola transacción, el movimiento (con `recurringRuleId`) y la
   * regla con el cursor avanzado y el monto confirmado (decisión 3). Si el período ya se resolvió,
   * `recurring-stale` y no se escribe nada: confirmar dos veces no duplica.
   */
  confirmOccurrence(
    ruleId: string,
    period: string,
    input: ConfirmOccurrenceInput,
    now: Date,
  ): Promise<Transaction> {
    return this.enqueue(async () => {
      const current = findOrThrow(this.snapshot.recurringRules, ruleId);
      const advanced = domain.advanceRule(current, period, domain.todayIn(now));
      const created = domain.createTransaction(
        newId(),
        { ...current.template, amountMinor: input.amountMinor, date: input.date, note: input.note },
        this.snapshot,
      );
      const tx: Transaction = { ...created, recurringRuleId: current.id };
      const rule = domain.withAmount(advanced, tx.amountMinor);
      const ops = await Promise.all([this.transactions.preparePut(tx), this.recurringRules.preparePut(rule)]);
      await this.commit(ops, (s) => ({
        ...s,
        transactions: [...s.transactions, tx],
        recurringRules: replaceById(s.recurringRules, rule),
      }));
      return tx;
    });
  }

  /** Saltea un período vencido: no se carga nada y el cursor avanza. */
  skipOccurrence(ruleId: string, period: string, now: Date): Promise<RecurringRule> {
    return this.enqueue(async () =>
      this.saveRule(
        domain.advanceRule(findOrThrow(this.snapshot.recurringRules, ruleId), period, domain.todayIn(now)),
      ),
    );
  }

  /** "Saltear los atrasados": deja solo el último período vencido (decisión 4). */
  skipOverdue(ruleId: string, now: Date): Promise<RecurringRule> {
    return this.enqueue(async () =>
      this.saveRule(domain.skipOverdue(findOrThrow(this.snapshot.recurringRules, ruleId), domain.todayIn(now))),
    );
  }

  /**
   * Un objetivo nuevo (docs/PLAN-F6.md). Con `initialMinor` > 0 ("Ya tenés ahorrado"), en la misma
   * escritura lleva un aporte fechado el último día del mes anterior: cuenta como lo de antes.
   */
  createGoal(input: GoalInput, initialMinor: number, now: Date): Promise<Goal> {
    return this.enqueue(async () => {
      const today = domain.todayIn(now);
      let goal = domain.createGoal(newId(), input, this.snapshot.goals, today);
      if (initialMinor !== 0) {
        goal = domain.addMovement(
          goal,
          newId(),
          { kind: 'deposit', amountMinor: initialMinor, date: domain.initialDepositDate(today), note: domain.INITIAL_NOTE },
          today,
        );
      }
      const op = await this.goals.preparePut(goal);
      await this.commit([op], (s) => ({ ...s, goals: [...s.goals, goal] }));
      return goal;
    });
  }

  updateGoal(id: string, input: GoalInput, now: Date): Promise<Goal> {
    return this.enqueue(async () =>
      this.saveGoal(
        domain.updateGoal(findOrThrow(this.snapshot.goals, id), input, this.snapshot.goals, domain.todayIn(now)),
      ),
    );
  }

  /** "Terminar" (decisión 6). */
  archiveGoal(id: string): Promise<Goal> {
    return this.enqueue(async () => this.saveGoal(domain.archiveGoal(findOrThrow(this.snapshot.goals, id))));
  }

  unarchiveGoal(id: string): Promise<Goal> {
    return this.enqueue(async () =>
      this.saveGoal(domain.unarchiveGoal(findOrThrow(this.snapshot.goals, id), this.snapshot.goals)),
    );
  }

  /** Borra el objetivo con sus movimientos: un solo registro, así que es atómico. */
  deleteGoal(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.goals, id);
      await this.commit([this.goals.prepareDelete(id)], (s) => ({ ...s, goals: removeById(s.goals, id) }));
    });
  }

  /** Un aporte o un retiro (decisión 7). */
  addGoalMovement(goalId: string, input: GoalMovementInput, now: Date): Promise<Goal> {
    return this.enqueue(async () =>
      this.saveGoal(domain.addMovement(findOrThrow(this.snapshot.goals, goalId), newId(), input, domain.todayIn(now))),
    );
  }

  deleteGoalMovement(goalId: string, movementId: string): Promise<Goal> {
    return this.enqueue(async () =>
      this.saveGoal(domain.removeMovement(findOrThrow(this.snapshot.goals, goalId), movementId)),
    );
  }

  /** Un presupuesto nuevo, con su monto desde el mes de hoy (`now` en Buenos Aires). docs/PLAN-F10.md §3. */
  createBudget(input: BudgetInput, now: Date): Promise<Budget> {
    return this.enqueue(async () => {
      const budget = domain.createBudget(
        newId(),
        input,
        this.snapshot.budgets,
        this.snapshot.categories,
        domain.todayIn(now),
      );
      const op = await this.budgets.preparePut(budget);
      await this.commit([op], (s) => ({ ...s, budgets: [...s.budgets, budget] }));
      return budget;
    });
  }

  /** El monto pasa a valer desde el mes de hoy (decisión 2). Con el mismo monto vigente no escribe. */
  setBudgetAmount(id: string, amountMinor: number, now: Date): Promise<Budget> {
    return this.enqueue(async () => {
      const current = findOrThrow(this.snapshot.budgets, id);
      const budget = domain.setBudgetAmount(current, amountMinor, domain.todayIn(now));
      if (budget === current) return current;
      const op = await this.budgets.preparePut(budget);
      await this.commit([op], (s) => ({ ...s, budgets: replaceById(s.budgets, budget) }));
      return budget;
    });
  }

  /** Borra el presupuesto entero, con su historia. */
  deleteBudget(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.budgets, id);
      await this.commit([this.budgets.prepareDelete(id)], (s) => ({ ...s, budgets: removeById(s.budgets, id) }));
    });
  }

  // -------------------------------------------------------------------------------------------------
  // Créditos (docs/PLAN-F11.md §3). Cada método escribe todo lo suyo en un solo `commit`.

  /**
   * Crea un crédito. Con `importKey` ("Cargar como crédito" desde el import, D9) guarda además la marca
   * `credit` de esa fila del reporte, en la misma escritura.
   */
  createCredit(input: CreditInput, now: Date, importKey?: string): Promise<Credit> {
    return this.enqueue(async () => {
      const credit = domain.createCredit(newId(), input, this.snapshot.categories, domain.todayIn(now));
      const mark = importKey === undefined ? null : this.creditMark(importKey, credit.id);
      const ops = [await this.credits.preparePut(credit), ...(mark === null ? [] : [await this.importRows.preparePut(mark)])];
      await this.commit(ops, (s) => ({
        ...s,
        credits: [...s.credits, credit],
        importRows: mark === null ? s.importRows : [...s.importRows, mark],
      }));
      return credit;
    });
  }

  /** "Ya está cargado como crédito" (D9): la fila del reporte es la compra de un crédito que ya existe. */
  linkImportToCredit(importKey: string, creditId: string): Promise<ImportRow> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.credits, creditId);
      // Un crédito es una sola compra: si ya tiene su fila del reporte, otra fila igual es otra compra.
      if (this.snapshot.importRows.some((mark) => domain.isCreditMark(mark) && mark.creditId === creditId)) {
        throw new domain.ValidationError('already-imported');
      }
      const mark = this.creditMark(importKey, creditId);
      await this.commit([await this.importRows.preparePut(mark)], (s) => ({ ...s, importRows: [...s.importRows, mark] }));
      return mark;
    });
  }

  editCredit(id: string, input: CreditEditInput): Promise<Credit> {
    return this.enqueue(async () =>
      this.saveCredit(domain.editCredit(findOrThrow(this.snapshot.credits, id), input, this.snapshot.categories)),
    );
  }

  editInstallment(id: string, number: number, input: InstallmentEditInput): Promise<Credit> {
    return this.enqueue(async () => this.saveCredit(domain.editInstallment(findOrThrow(this.snapshot.credits, id), number, input)));
  }

  /** Paga un grupo de cuotas con un gasto nuevo (D4 y D6): el gasto y el crédito, juntos. */
  payInstallments(id: string, numbers: readonly number[], input: PayInput): Promise<CreditPaymentResult> {
    return this.enqueue(async () => {
      const paid = domain.payInstallments(findOrThrow(this.snapshot.credits, id), numbers, input, newId(), this.snapshot);
      return this.saveCreditPayment(paid, 'create');
    });
  }

  /** "Ya está cargado" (D5): la cuota se vincula a un gasto que ya existe, que pasa a llevar la marca del crédito. */
  linkInstallment(id: string, number: number, transactionId: string): Promise<CreditPaymentResult> {
    return this.enqueue(async () => {
      const tx = findOrThrow(this.snapshot.transactions, transactionId);
      const paid = domain.linkInstallment(findOrThrow(this.snapshot.credits, id), number, tx, this.snapshot.categories);
      return this.saveCreditPayment(paid, 'update');
    });
  }

  /** "Marcar sin movimiento" (D5). */
  markInstallmentPaid(id: string, number: number, date: string): Promise<Credit> {
    return this.enqueue(async () =>
      this.saveCredit(domain.markInstallmentPaid(findOrThrow(this.snapshot.credits, id), number, date)),
    );
  }

  /**
   * "Deshacer el pago" (D6): la cuota (y su grupo) vuelve a sin pagar. Si la app creó el gasto, se borra (con sus
   * marcas del import, como `deleteTransaction`); si estaba vinculado, solo pierde la marca del crédito.
   */
  unpayInstallment(id: string, number: number): Promise<Credit> {
    return this.enqueue(async () => {
      const result = domain.unpayInstallment(findOrThrow(this.snapshot.credits, id), number);
      const credit = result.credit;
      const txRef = result.transaction;
      const tx = txRef === null ? undefined : this.snapshot.transactions.find((item) => item.id === txRef.id);
      if (txRef === null || tx === undefined) return this.saveCredit(credit);
      if (!txRef.linked) {
        const ops = [...(await this.deleteTransactionOps(tx.id)), await this.credits.preparePut(credit)];
        await this.commit(ops, (s) => ({
          ...this.withoutTransaction(s, tx.id),
          credits: replaceById(s.credits, credit),
        }));
        return credit;
      }
      const unlinked = Object.fromEntries(
        Object.entries(tx).filter(([name]) => name !== 'creditId' && name !== 'creditInstallment'),
      ) as Transaction;
      const ops = [await this.transactions.preparePut(unlinked), await this.credits.preparePut(credit)];
      await this.commit(ops, (s) => ({
        ...s,
        transactions: replaceById(s.transactions, unlinked),
        credits: replaceById(s.credits, credit),
      }));
      return credit;
    });
  }

  /**
   * Borra un crédito sin pagos con gasto (`credit-has-payments` si no). Las marcas `credit` del import que
   * apuntan a él se borran en la misma escritura: esas filas vuelven a pendientes.
   */
  deleteCredit(id: string): Promise<void> {
    return this.enqueue(async () => {
      domain.assertCanDeleteCredit(findOrThrow(this.snapshot.credits, id));
      const marks = this.snapshot.importRows.filter((mark) => domain.isCreditMark(mark) && mark.creditId === id);
      const markIds = new Set(marks.map((mark) => mark.id));
      const ops = [this.credits.prepareDelete(id), ...marks.map((mark) => this.importRows.prepareDelete(mark.id))];
      await this.commit(ops, (s) => ({
        ...s,
        credits: removeById(s.credits, id),
        importRows: s.importRows.filter((mark) => !markIds.has(mark.id)),
      }));
    });
  }

  /** La marca `credit` de una fila de Mercado Pago. Una fila ya procesada da `already-imported`. */
  private creditMark(key: string, creditId: string): ImportRow {
    if (key === '' || this.snapshot.importRows.some((mark) => mark.key === key)) {
      throw new domain.ValidationError('already-imported');
    }
    return { id: newId(), provider: 'mercadopago', key, decision: 'credit', creditId };
  }

  private async saveCredit(credit: Credit): Promise<Credit> {
    const op = await this.credits.preparePut(credit);
    await this.commit([op], (s) => ({ ...s, credits: replaceById(s.credits, credit) }));
    return credit;
  }

  private async saveCreditPayment(paid: CreditPaymentResult, mode: 'create' | 'update'): Promise<CreditPaymentResult> {
    const { credit, transaction } = paid;
    const ops = [await this.transactions.preparePut(transaction), await this.credits.preparePut(credit)];
    await this.commit(ops, (s) => ({
      ...s,
      transactions: mode === 'create' ? [...s.transactions, transaction] : replaceById(s.transactions, transaction),
      credits: replaceById(s.credits, credit),
    }));
    return paid;
  }

  /** Borrar un movimiento: el movimiento, sus marcas del import y, si pagaba cuotas, el crédito sin esos pagos. */
  private async deleteTransactionOps(id: string): Promise<WriteOp[]> {
    const marks = this.snapshot.importRows.filter((mark) => domain.isLinked(mark) && mark.transactionId === id);
    const credits = this.creditsUnpaidBy(id);
    return [
      this.transactions.prepareDelete(id),
      ...marks.map((mark) => this.importRows.prepareDelete(mark.id)),
      ...(await Promise.all(credits.map((credit) => this.credits.preparePut(credit)))),
    ];
  }

  private withoutTransaction(s: VaultSnapshot, id: string): VaultSnapshot {
    const changed = new Map(this.creditsUnpaidBy(id).map((credit) => [credit.id, credit]));
    return {
      ...s,
      transactions: removeById(s.transactions, id),
      importRows: s.importRows.filter((mark) => !(domain.isLinked(mark) && mark.transactionId === id)),
      credits: s.credits.map((credit) => changed.get(credit.id) ?? credit),
    };
  }

  /**
   * Los créditos con cuotas pagadas por alguno de esos movimientos, ya sin esos pagos. Acumula todos los borrados:
   * dos gastos de un mismo lote pueden pagar cuotas del mismo crédito.
   */
  private creditsUnpaidBy(transactionIds: string | Iterable<string>): Credit[] {
    const ids = typeof transactionIds === 'string' ? [transactionIds] : [...transactionIds];
    return this.snapshot.credits.flatMap((credit) => {
      const next = ids.reduce((current, id) => domain.unpayTransaction(current, id), credit);
      return next === credit ? [] : [next];
    });
  }

  private async saveRule(rule: RecurringRule): Promise<RecurringRule> {
    const op = await this.recurringRules.preparePut(rule);
    await this.commit([op], (s) => ({ ...s, recurringRules: replaceById(s.recurringRules, rule) }));
    return rule;
  }

  private async saveGoal(goal: Goal): Promise<Goal> {
    const op = await this.goals.preparePut(goal);
    await this.commit([op], (s) => ({ ...s, goals: replaceById(s.goals, goal) }));
    return goal;
  }

  private async saveCard(card: Card): Promise<Card> {
    const op = await this.cards.preparePut(card);
    await this.commit([op], (s) => ({ ...s, cards: replaceById(s.cards, card) }));
    return card;
  }

  /**
   * Una sola transacción con todo lo por defecto y el marcador `settings`. Los ids son fijos:
   * si dos cargas siembran a la vez, la segunda sobrescribe con lo mismo y no duplica.
   * El marcador se mira sin descifrar: un `settings` dañado no dispara una resiembra.
   */
  private async seedIfNeeded(): Promise<void> {
    if ((await this.adapter.get('settings', domain.SETTINGS_ID)) !== undefined) return;
    const ops: WriteOp[] = await Promise.all([
      ...domain.DEFAULT_CATEGORIES.map((category) => this.categories.preparePut(category)),
      ...domain.DEFAULT_ACCOUNTS.map((account) => this.accounts.preparePut(account)),
      this.settings.preparePut({ id: domain.SETTINGS_ID, dataVersion: DATA_VERSION }),
    ]);
    await this.persist(ops);
  }

  private async loadAll<T extends { id: string }>(
    name: string,
    repo: EncryptedRepo<T>,
    byStore: ReadonlyMap<string, readonly EncryptedRecord[]>,
  ): Promise<T[]> {
    try {
      return await repo.openAll(byStore.get(name) ?? []);
    } catch (error) {
      throw isCorruption(error) ? new CorruptDataError(name) : error;
    }
  }

  /** Orden: 1) ya validado y cifrado, 2) transacción, 3) recién ahí snapshot nuevo y aviso. */
  private async commit(
    ops: readonly WriteOp[],
    next: (current: VaultSnapshot) => VaultSnapshot,
  ): Promise<void> {
    await this.persist(ops);
    this.snapshot = next(this.snapshot);
    this.emit();
  }

  /**
   * La única puerta al adapter: toda escritura del store pasa por acá (commit, siembra y
   * migración). En solo lectura lanza antes de tocarlo.
   */
  private persist(ops: readonly WriteOp[]): Promise<void> {
    if (this.readOnly) return Promise.reject(new ReadOnlyVaultError());
    if (this.revoked) return Promise.reject(new VaultOpenedElsewhereError());
    const gate = this.writeGate;
    if (gate === undefined || this.loading) return this.adapter.transaction(ops);
    // Con el lock de escritura, y mirando de nuevo: otra ventana pudo quedarse con la billetera mientras esperaba.
    // Con tope: si otra ventana (suspendida) se quedó con el lock de escritura, el guardado corre igual al vencer.
    return gate(
      () => (this.revoked ? Promise.reject(new VaultOpenedElsewhereError()) : this.adapter.transaction(ops)),
      LOAD_WAIT_MS,
    );
  }

  /**
   * La cola de escrituras. En solo lectura rechaza antes de validar o de cifrar: todo método nuevo
   * que la use queda bloqueado por defecto. Las lecturas usan `enqueueRead`.
   */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.readOnly) return Promise.reject(new ReadOnlyVaultError());
    if (this.revoked) return Promise.reject(new VaultOpenedElsewhereError());
    return this.enqueueRead(task);
  }

  /** La misma cola, sin la guardia: solo para lecturas (`exportData`, `whenIdle`). */
  private enqueueRead<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
