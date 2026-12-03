export function InstallScreen() {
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
    </main>
  );
}
