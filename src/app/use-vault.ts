import { useSyncExternalStore } from 'react';
import { DEFAULT_DUE_NOTICE_DAYS } from '../domain';
import { useSession } from './session';
import type { VaultSnapshot, VaultStore } from './vault-store';

const noopSubscribe = (): (() => void) => () => undefined;
export const EMPTY_SNAPSHOT: VaultSnapshot = {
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
  dueNoticeDays: DEFAULT_DUE_NOTICE_DAYS,
};
const getEmpty = (): VaultSnapshot => EMPTY_SNAPSHOT;

/** Solo válido con la sesión desbloqueada: si no, lanza. */
export function useVault(): { snapshot: VaultSnapshot; store: VaultStore } {
  const { getStore } = useSession();
  const store = getStore();
  // El hook se llama siempre (reglas de hooks); recién después se valida el estado.
  const snapshot = useSyncExternalStore(
    store === null ? noopSubscribe : store.subscribe,
    store === null ? getEmpty : store.getSnapshot,
  );
  if (store === null) {
    throw new Error('useVault solo se usa con la sesión desbloqueada.');
  }
  return { snapshot, store };
}
