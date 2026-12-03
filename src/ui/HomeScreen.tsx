import { useSession, useVault } from '../app';

export function HomeScreen() {
  const { lock, persistence } = useSession();
  const { snapshot } = useVault();
  return (
    <main>
      <h1>Bóveda abierta</h1>
      {persistence === 'denied' && (
        <p className="warning" role="alert">
          El navegador puede borrar los datos. Hacé backups.
        </p>
      )}
      <p>
        {String(snapshot.accounts.length)} cuentas · {String(snapshot.categories.length)} categorías ·{' '}
        {String(snapshot.transactions.length)} movimientos
      </p>
      <button type="button" onClick={lock}>
        Bloquear
      </button>
    </main>
  );
}
