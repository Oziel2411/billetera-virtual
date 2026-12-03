import { Component } from 'react';
import type { ReactNode } from 'react';

interface State {
  readonly hasError: boolean;
}

/**
 * Atrapa errores lanzados durante el render de sus hijos y muestra un texto fijo
 * (nunca `error.message`, que podría tener datos).
 *
 * NO atrapa errores asíncronos: ni los de handlers de eventos, ni los de promesas
 * (`await`, `.then`), ni los de timers. Esos tienen que manejarse donde ocurren.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  override render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <main>
        <h1>Algo salió mal</h1>
        <p className="error" role="alert">
          Algo salió mal. La app se bloqueó por seguridad.
        </p>
        <button
          type="button"
          onClick={() => {
            window.location.reload();
          }}
        >
          Reiniciar
        </button>
      </main>
    );
  }
}
