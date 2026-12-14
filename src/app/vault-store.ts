import { DecryptionError } from '../crypto';
import * as domain from '../domain';
import type {
  Account,
  AccountInput,
  Card,
  CardDaysInput,
  CardInput,
  CardPayment,
  Category,
  CategoryInput,
  LocalDate,
  PaymentInput,
  Transaction,
  TransactionInput,
  YearMonth,
} from '../domain';
import { EncryptedRepo, IntegrityError, newId } from '../storage';
import type { StorageAdapter, WriteOp } from '../storage';
import { CorruptDataError, UnsupportedDataVersionError } from './errors';

/** 2: tarjetas y compras con tarjeta (F4a). 3: cuotas (F4b). 4: pagos de resumen, `cardPayments` (F4c). */
export const DATA_VERSION = 4;

export interface VaultSnapshot {
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
  readonly cards: readonly Card[];
  readonly transactions: readonly Transaction[];
  readonly cardPayments: readonly CardPayment[];
  /** Fecha del último backup compartido o descargado (`settings.lastBackupOn`). */
  readonly lastBackupOn: LocalDate | null;
}

/** El registro `settings` tal como está guardado: con sus claves desconocidas. */
export interface VaultSettings {
  readonly id: string;
  readonly dataVersion: number;
  /** No sube `dataVersion`: una app anterior la conserva sin entenderla. */
  readonly lastBackupOn?: LocalDate;
}

/** Lo que se exporta en un backup: `settings` y cada colección, desde la memoria. */
export interface VaultExport {
  readonly settings: VaultSettings;
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
  readonly cards: readonly Card[];
  readonly transactions: readonly Transaction[];
  readonly cardPayments: readonly CardPayment[];
}

/** Preserva las claves desconocidas, como los parsers del dominio. `lastBackupOn` se valida si está. */
function parseSettings(value: unknown): VaultSettings {
  if (!domain.isRecord(value)) throw new domain.InvalidEntityError('settings', 'root');
  const settings: VaultSettings = {
    ...value,
    id: domain.readString(value, 'settings', 'id'),
    dataVersion: domain.readSafeInt(value, 'settings', 'dataVersion', { min: 1 }),
  };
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
  lastBackupOn: null,
};

function replaceById<T extends { readonly id: string }>(items: readonly T[], next: T): T[] {
  return items.map((item) => (item.id === next.id ? next : item));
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
  private readonly settings: EncryptedRepo<VaultSettings>;

  constructor(
    private readonly adapter: StorageAdapter,
    key: CryptoKey,
  ) {
    this.accounts = new EncryptedRepo(adapter, key, 'accounts', domain.parseAccount);
    this.categories = new EncryptedRepo(adapter, key, 'categories', domain.parseCategory);
    this.cards = new EncryptedRepo(adapter, key, 'cards', domain.parseCard);
    this.transactions = new EncryptedRepo(adapter, key, 'transactions', domain.parseTransaction);
    this.cardPayments = new EncryptedRepo(adapter, key, 'cardPayments', domain.parsePayment);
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

  /** Siembra si falta el marcador `settings` y descifra todo a memoria. Falla cerrada. */
  async load(): Promise<void> {
    await this.seedIfNeeded();

    let settings: VaultSettings | undefined;
    try {
      settings = await this.settings.get(domain.SETTINGS_ID);
    } catch (error) {
      throw isCorruption(error) ? new CorruptDataError('settings') : error;
    }
    if (settings === undefined) throw new CorruptDataError('settings');
    // Antes de validar el resto: datos de una versión nueva pueden no pasar los parsers actuales.
    if (settings.dataVersion > DATA_VERSION) throw new UnsupportedDataVersionError();

    const accounts = await this.loadAll('accounts', this.accounts);
    const categories = await this.loadAll('categories', this.categories);
    const cards = await this.loadAll('cards', this.cards);
    const transactions = await this.loadAll('transactions', this.transactions);
    const cardPayments = await this.loadAll('cardPayments', this.cardPayments);
    // Invariante: no hay pagos de resumen en una bóveda anterior a la versión 4 (F4c).
    if (settings.dataVersion < 4 && cardPayments.length > 0) throw new CorruptDataError('cardPayments');

    // Migración a la versión actual. Va después de cargar y validar todo y antes de emitir: ninguna
    // escritura de tarjetas puede ocurrir mientras `settings.dataVersion` siga siendo el viejo.
    // Si falla, `load()` lanza y no se escribió nada de la versión nueva.
    if (settings.dataVersion < DATA_VERSION) {
      const migrated: VaultSettings = { ...settings, dataVersion: DATA_VERSION };
      const op = await this.settings.preparePut(migrated);
      await this.adapter.transaction([op]);
      settings = migrated;
    }

    this.settingsRecord = settings;
    this.snapshot = {
      accounts,
      categories,
      cards,
      transactions,
      cardPayments,
      lastBackupOn: settings.lastBackupOn ?? null,
    };
    this.emit();
  }

  /**
   * Los datos para un backup, desde la memoria. Entra en la cola de escrituras: ve el estado
   * posterior a cualquier escritura pendiente. La memoria coincide con el disco porque el snapshot
   * cambia recién después de confirmar cada transacción.
   */
  exportData(): Promise<VaultExport> {
    return this.enqueue(() => {
      const settings = this.settingsRecord;
      if (settings === null) return Promise.reject(new Error('La bóveda no está cargada.'));
      const { accounts, categories, cards, transactions, cardPayments } = this.snapshot;
      return Promise.resolve({ settings, accounts, categories, cards, transactions, cardPayments });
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

  /** Se resuelve cuando terminan las escrituras ya encoladas (falle o no cada una). */
  whenIdle(): Promise<void> {
    return this.enqueue(() => Promise.resolve()).catch(() => undefined);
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
      domain.assertCanDeleteAccount(id, this.snapshot.transactions);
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
      domain.assertCanDeleteCard(id, this.snapshot.transactions, this.snapshot.cardPayments);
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
      domain.assertCanDeleteCategory(id, this.snapshot.transactions);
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

  deleteTransaction(id: string): Promise<void> {
    return this.enqueue(async () => {
      findOrThrow(this.snapshot.transactions, id);
      await this.commit([this.transactions.prepareDelete(id)], (s) => ({
        ...s,
        transactions: removeById(s.transactions, id),
      }));
    });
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
    await this.adapter.transaction(ops);
  }

  private async loadAll<T extends { id: string }>(
    name: string,
    repo: EncryptedRepo<T>,
  ): Promise<T[]> {
    try {
      return await repo.getAll();
    } catch (error) {
      throw isCorruption(error) ? new CorruptDataError(name) : error;
    }
  }

  /** Orden: 1) ya validado y cifrado, 2) transacción, 3) recién ahí snapshot nuevo y aviso. */
  private async commit(
    ops: readonly WriteOp[],
    next: (current: VaultSnapshot) => VaultSnapshot,
  ): Promise<void> {
    await this.adapter.transaction(ops);
    this.snapshot = next(this.snapshot);
    this.emit();
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
