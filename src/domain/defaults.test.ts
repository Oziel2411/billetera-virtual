import { describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, SETTINGS_ID, parseAccount, parseCategory } from './index';

// domain no importa storage: se repite la regla de `isUuid` (acá, más estricta: versión 4, variante 8/9/a/b).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('defaults', () => {
  const ids = [SETTINGS_ID, ...DEFAULT_ACCOUNTS.map((a) => a.id), ...DEFAULT_CATEGORIES.map((c) => c.id)];

  it('ids UUID v4, sin repetidos', () => {
    expect(ids).toHaveLength(19);
    for (const id of ids) expect(id).toMatch(UUID_RE);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('sin nombres duplicados por kind', () => {
    const keys = DEFAULT_CATEGORIES.map((c) => `${c.kind}:${c.name.toLocaleLowerCase('es-AR')}`);
    expect(new Set(keys).size).toBe(keys.length);
    const accounts = DEFAULT_ACCOUNTS.map((a) => a.name.toLocaleLowerCase('es-AR'));
    expect(new Set(accounts).size).toBe(accounts.length);
  });

  it('15 categorías (12 gastos + 3 ingresos) y 3 cuentas ARS, todas parseables', () => {
    expect(DEFAULT_CATEGORIES.filter((c) => c.kind === 'expense')).toHaveLength(12);
    expect(DEFAULT_CATEGORIES.filter((c) => c.kind === 'income')).toHaveLength(3);
    expect(DEFAULT_ACCOUNTS.map((a) => [a.name, a.type, a.currency])).toStrictEqual([
      ['Efectivo', 'cash', 'ARS'],
      ['Mercado Pago', 'wallet', 'ARS'],
      ['Banco', 'bank', 'ARS'],
    ]);
    for (const c of DEFAULT_CATEGORIES) expect(parseCategory(c)).toStrictEqual(c);
    for (const a of DEFAULT_ACCOUNTS) expect(parseAccount(a)).toStrictEqual(a);
  });
});
