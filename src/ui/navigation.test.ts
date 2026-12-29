import { describe, expect, it } from 'vitest';
import { currentModule, goBack, openModule } from './navigation';
import type { Trail } from './navigation';

const start: Trail = ['start'];

describe('navegación', () => {
  it('una pestaña reinicia el recorrido', () => {
    const inside = openModule(openModule(start, 'budgets'), 'entry');
    expect(openModule(inside, 'history')).toEqual(['history']);
    expect(openModule(inside, 'start')).toEqual(['start']);
  });

  it('volver lleva por donde se llegó', () => {
    const budgets = openModule(start, 'budgets');
    expect(currentModule(budgets)).toBe('budgets');
    expect(goBack(budgets)).toEqual(['start']);
    const imported = openModule(['cards'], 'import');
    expect(goBack(imported)).toEqual(['cards']);
  });

  it('Inicio, Presupuestos, Cargar y volver dos veces', () => {
    const entry = openModule(openModule(start, 'budgets'), 'entry');
    expect(currentModule(entry)).toBe('entry');
    const back = goBack(entry);
    expect(currentModule(back)).toBe('budgets');
    expect(goBack(back)).toEqual(['start']);
  });

  it('abrir lo que ya está no lo duplica', () => {
    const budgets = openModule(start, 'budgets');
    expect(openModule(budgets, 'budgets')).toEqual(['start', 'budgets']);
    expect(openModule(openModule(budgets, 'entry'), 'budgets')).toEqual(['start', 'budgets']);
  });

  it('volver en la raíz no cambia nada', () => {
    expect(goBack(start)).toBe(start);
    expect(currentModule(start)).toBe('start');
  });
});
