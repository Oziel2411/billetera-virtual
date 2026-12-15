import { OpenBackupFlow, ViewingClosedNotice, useBackupFlow } from './OpenBackupFlow';

/** Sin IndexedDB (por ejemplo, una ventana privada). Ver un backup no necesita guardar nada (F8b). */
export function StorageUnavailableScreen() {
  const flow = useBackupFlow();

  if (flow.isOpen) {
    return (
      <main>
        <h1>Ver un backup</h1>
        <OpenBackupFlow flow={flow} mode="view" />
      </main>
    );
  }

  return (
    <main>
      <h1>Almacenamiento no disponible</h1>
      <p className="error" role="alert">
        No se pudo abrir el almacenamiento del navegador. Si estás en una pestaña privada,
        abrí la app desde el ícono de inicio.
      </p>
      <section className="viewer-entry" aria-labelledby="viewer-entry-title">
        <p id="viewer-entry-title">Igual podés ver un backup: no hace falta guardar nada.</p>
        <ViewingClosedNotice />
        <button type="button" onClick={flow.openView}>
          Ver un backup
        </button>
      </section>
    </main>
  );
}
