import { DecryptionError } from '../crypto';
import * as domain from '../domain';
import type {
  Account,
  AccountInput,
  Category,
  CategoryInput,
  Transaction,
  TransactionInput,
} from '../domain';
import { EncryptedRepo, IntegrityError, newId } from '../storage';
import type { StorageAdapter, WriteOp } from '../storage';
import { CorruptDataError, UnsupportedDataVersionError } from './errors';

export const DATA_VERSION = 1;

export interface VaultSnapshot {
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
  readonly transactions: readonly Transaction[];
}

interface Settings {
  readonly id: string;
  readonly dataVersion: number;
}

/** Preserva las claves desconocidas, como los parsers del dominio. */
function parseSettings(value: unknown): Settings {
  if (!domain.isRecord(value)) throw new domain.InvalidEntityError('settings', 'root');
  return {
    ...value,
    id: domain.readString(value, 'settings', 'id'),
    dataVersion: domain.readSafeInt(value, 'settings', 'dataVersion', { min: 1 }),
  };
}

const EMPTY: VaultSnapshot = { accounts: [], categories: [], transactions: [] };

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
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  private readonly accounts: EncryptedRepo<Account>;
  private readonly categories: EncryptedRepo<Category>;
  private readonly transactions: EncryptedRepo<Transaction>;
  private readonly settings: EncryptedRepo<Settings>;

  constructor(
    private readonly adapter: StorageAdapter,
    key: CryptoKey,
  ) {
    this.accounts = new EncryptedRepo(adapter, key, 'accounts', domain.parseAccount);
    this.categories = new EncryptedRepo(adapter, key, 'categories', domain.parseCategory);
    this.transactions = new EncryptedRepo(adapter, key, 'transactions', domain.parseTransaction);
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

    let settings: Settings | undefined;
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
    const transactions = await this.loadAll('transactions', this.transactions);
    this.snapshot = { accounts, categories, transactions };
    this.emit();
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
