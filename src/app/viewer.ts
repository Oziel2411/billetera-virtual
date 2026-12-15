// Modo consulta (docs/PLAN-F8b.md §1.2): un backup validado, abierto en solo lectura y solo en
// memoria. Nada de acá recibe el adapter de IndexedDB.
import type { LocalDate } from '../domain';
import { MemoryAdapter } from '../storage';
import type { StagedBackup } from './backup';
import { VaultStore } from './vault-store';

/** Lo que dura una consulta. Vive en un ref de la sesión, nunca en el estado de React. */
export interface ViewedBackup {
  /** Sobre un `MemoryAdapter` propio y con `readOnly`: ninguna escritura llega a ningún adapter. */
  readonly store: VaultStore;
  /** El día en que se exportó el backup: el encabezado y el mes en que abren Historial y Resumen. */
  readonly exportedOn: LocalDate;
}

/**
 * Arma la consulta con los registros ya validados del staging (lo que se ve es lo validado). El
 * store del staging no sirve: su `load()` escribió la migración, y este nunca tuvo una puerta abierta.
 */
export async function openViewer(staged: StagedBackup): Promise<ViewedBackup> {
  const memory = new MemoryAdapter();
  await memory.transaction(staged.records.map((record) => ({ type: 'put' as const, record })));
  const store = new VaultStore(memory, staged.key, { readOnly: true });
  await store.load();
  return { store, exportedOn: staged.summary.exportedOn };
}
