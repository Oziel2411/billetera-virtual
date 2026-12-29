// Por dónde se navega la app desbloqueada (docs/PLAN-R6.md, R6b). Puro: se testea sin componentes.

export type Tab = 'start' | 'history' | 'cards' | 'more';

export type Module = Tab | 'entry' | 'summary' | 'budgets' | 'goals' | 'recurring' | 'import' | 'backup' | 'settings';

/** Por dónde se llegó: el primero es la pestaña y el último, lo que se ve. */
export type Trail = readonly [Tab, ...Module[]];

function isTab(module: Module): module is Tab {
  return module === 'start' || module === 'history' || module === 'cards' || module === 'more';
}

export function currentModule(trail: Trail): Module {
  return trail[trail.length - 1] ?? trail[0];
}

export function openModule(trail: Trail, target: Module): Trail {
  // Una pestaña empieza de nuevo.
  if (isTab(target)) return [target];
  const [tab, ...rest] = trail;
  const index = rest.indexOf(target);
  // Lo que ya está en el recorrido no se repite: se vuelve hasta ahí.
  return index === -1 ? [tab, ...rest, target] : [tab, ...rest.slice(0, index + 1)];
}

export function goBack(trail: Trail): Trail {
  const [tab, ...rest] = trail;
  return rest.length === 0 ? trail : [tab, ...rest.slice(0, -1)];
}
