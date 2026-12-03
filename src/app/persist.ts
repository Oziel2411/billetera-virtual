export type PersistenceResult = 'granted' | 'denied' | 'unsupported';

/** Pide almacenamiento persistente. Nunca lanza. */
export async function requestPersistence(nav: Navigator = navigator): Promise<PersistenceResult> {
  try {
    if (!('storage' in nav) || !('persist' in nav.storage) || !('persisted' in nav.storage)) {
      return 'unsupported';
    }
    if (await nav.storage.persisted()) {
      return 'granted';
    }
    return (await nav.storage.persist()) ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}
