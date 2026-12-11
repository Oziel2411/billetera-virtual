import { describe, expect, it } from 'vitest';
import { MIN_PASSPHRASE_CODEPOINTS } from '../crypto';
import { lengthStatus } from './passphrase-hint';

describe('lengthStatus', () => {
  it('el texto vacío da 0 y no alcanza', () => {
    const s = lengthStatus('', 12);
    expect(s.count).toBe(0);
    expect(s.ok).toBe(false);
    expect(s.text).toBe('0 de 12 caracteres como mínimo');
  });

  it('11 no alcanza y 12 sí (el borde)', () => {
    expect(lengthStatus('a'.repeat(11), 12)).toMatchObject({ count: 11, ok: false });
    const s = lengthStatus('a'.repeat(12), 12);
    expect(s).toMatchObject({ count: 12, ok: true });
    expect(s.text).toBe('Largo suficiente (12 caracteres)');
  });

  it('un emoji cuenta como 1 (code points, no unidades UTF-16)', () => {
    expect(lengthStatus('😀', 12).count).toBe(1);
  });

  it('e + acento combinado cuenta como 1 porque se normaliza a NFC', () => {
    expect(lengthStatus('é', 12).count).toBe(1);
  });

  it('usa el mismo mínimo que la validación de la bóveda', () => {
    const justo = 'x'.repeat(MIN_PASSPHRASE_CODEPOINTS);
    expect(lengthStatus(justo, MIN_PASSPHRASE_CODEPOINTS).ok).toBe(true);
  });
});
