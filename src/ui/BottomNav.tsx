import { Icon } from './icons';
import type { IconName } from './icons';
import type { Module, Tab } from './navigation';

interface BottomNavProps {
  readonly active: Tab;
  /** `false` cuando se ve una pantalla de adentro de la pestaña. */
  readonly exact: boolean;
  readonly onOpen: (target: Module) => void;
}

interface NavTabProps extends BottomNavProps {
  readonly id: Tab;
  readonly icon: IconName;
  readonly label: string;
  /** El nombre completo, cuando la etiqueta que se ve está abreviada. */
  readonly spoken?: string;
}

function NavTab({ id, icon, label, spoken, active, exact, onOpen }: NavTabProps) {
  const current = active !== id ? undefined : exact ? 'page' : 'true';
  return (
    <button
      type="button"
      className="bottom-nav-tab"
      aria-current={current}
      onClick={() => {
        onOpen(id);
      }}
    >
      <Icon name={icon} />
      {spoken === undefined ? (
        <span>{label}</span>
      ) : (
        <>
          <span aria-hidden="true">{label}</span>
          <span className="visually-hidden">{spoken}</span>
        </>
      )}
    </button>
  );
}

/** El menú de abajo (docs/PLAN-R6.md, decisión 1). El + es la única acción con el degradado coral. */
export function BottomNav(props: BottomNavProps) {
  return (
    <nav className="bottom-nav" aria-label="Principal">
      <div className="bottom-nav-items">
        <NavTab {...props} id="start" icon="house" label="Inicio" />
        <NavTab {...props} id="history" icon="list" label="Movim." spoken="Movimientos" />
        <button
          type="button"
          className="bottom-nav-add"
          onClick={() => {
            props.onOpen('entry');
          }}
        >
          <Icon name="plus" />
          <span className="visually-hidden">Cargar un movimiento</span>
        </button>
        <NavTab {...props} id="cards" icon="credit-card" label="Tarjetas" />
        <NavTab {...props} id="more" icon="ellipsis" label="Más" />
      </div>
    </nav>
  );
}
