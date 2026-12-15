import { useSyncExternalStore } from 'react';
import type { LocalDate } from '../domain';
import { useSession } from './session';
import { EMPTY_SNAPSHOT } from './use-vault';
import type { VaultSnapshot } from './vault-store';

const noopSubscribe = (): (() => void) => () => undefined;
const getEmpty = (): VaultSnapshot => EMPTY_SNAPSHOT;

/**
 * El backup abierto en modo consulta (docs/PLAN-F8b.md §1.2). Devuelve los datos, nunca el store:
 * la UI de la consulta no tiene cómo llamar a una escritura. Solo válido con `'viewing'`.
 */
export function useViewedBackup(): { snapshot: VaultSnapshot; exportedOn: LocalDate } {
  const { getViewer } = useSession();
  const viewer = getViewer();
  // El hook se llama siempre (reglas de hooks); recién después se valida el estado.
  const snapshot = useSyncExternalStore(
    viewer === null ? noopSubscribe : viewer.store.subscribe,
    viewer === null ? getEmpty : viewer.store.getSnapshot,
  );
  if (viewer === null) {
    throw new Error('useViewedBackup solo se usa con un backup abierto en modo consulta.');
  }
  return { snapshot, exportedOn: viewer.exportedOn };
}
