import { OpenBackupFlow, ViewingClosedNotice, useBackupFlow } from './OpenBackupFlow';

export function InstallScreen() {
  const flow = useBackupFlow();

  // F8b: en una pestaña común solo se puede ver un backup, nunca restaurarlo.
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
      <h1>Instalá la app</h1>
      <p>Para guardar tus datos de forma segura, la billetera tiene que abrirse desde el ícono de inicio.</p>
      <ol>
        <li>Abrí esta página en Safari.</li>
        <li>Tocá Compartir.</li>
        <li>Elegí «Agregar a inicio».</li>
        <li>Abrí la app desde el ícono que quedó en tu pantalla.</li>
      </ol>
      <p className="hint">
        ¿Por qué? Safari guarda los datos de la pestaña aparte de los de la app instalada, y puede
        borrarlos si no la usás durante un tiempo. Si crearas la bóveda acá, la perderías.
      </p>
      <section className="viewer-entry" aria-labelledby="viewer-entry-title">
        <h2 id="viewer-entry-title">¿Estás en la compu?</h2>
        <p>Podés ver un backup sin instalar nada. Se abre en solo lectura y no se guarda nada.</p>
        <ViewingClosedNotice />
        <button type="button" onClick={flow.openView}>
          Ver un backup
        </button>
      </section>
    </main>
  );
}
