import { describe, expect, it } from 'vitest';
import {
  bytesEqual,
  describeError,
  errorHint,
  parseUaVersions,
  shortHash,
  shortHex,
  toBytes,
  verdict,
  verdictText,
} from './diagnostics';

const IOS_18_2 =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
const IOS_26 =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const IOS_STANDALONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const IPAD_AS_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

describe('parseUaVersions', () => {
  it('iPhone con iOS 18.2 en Safari', () => {
    expect(parseUaVersions(IOS_18_2)).toEqual({ os: '18.2', safari: '18.2', device: 'iPhone' });
  });

  it('iOS 26: el OS queda congelado en 18.6 y Version dice 26.0', () => {
    expect(parseUaVersions(IOS_26)).toEqual({ os: '18.6', safari: '26.0', device: 'iPhone' });
  });

  it('desde el ícono puede faltar Version/, y lee el parche del OS', () => {
    expect(parseUaVersions(IOS_STANDALONE)).toEqual({ os: '18.3.1', safari: null, device: 'iPhone' });
  });

  it('un iPad que se presenta como Mac no tiene token de iOS', () => {
    expect(parseUaVersions(IPAD_AS_MAC)).toEqual({ os: null, safari: '18.1', device: 'Mac' });
  });

  it('Android no tiene versión de iOS', () => {
    expect(parseUaVersions(ANDROID)).toEqual({ os: null, safari: null, device: 'otro' });
  });
});

describe('bytesEqual', () => {
  it('iguales, uno distinto y largos distintos', () => {
    expect(bytesEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(bytesEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
  });
});

describe('shortHash', () => {
  it('SHA-256 de "abc" empieza con ba7816bf', async () => {
    expect(await shortHash(new TextEncoder().encode('abc'))).toBe('ba7816bf');
  });

  it('siempre da 8 caracteres hexa', async () => {
    const h = await shortHash(new Uint8Array(32));
    expect(h).toMatch(/^[0-9a-f]{8}$/);
  });

  it('shortHex rellena con ceros', () => {
    expect(shortHex(new Uint8Array([0, 1, 0x0a, 0xff, 9]))).toBe('00010aff');
  });
});

describe('describeError y errorHint', () => {
  it('DOMException con nombre y mensaje', () => {
    const e = new DOMException('The operation is not allowed.', 'NotAllowedError');
    expect(describeError(e)).toBe('NotAllowedError: The operation is not allowed.');
    expect(errorHint(e)).toMatch(/Cancelaste/);
  });

  it('Error común', () => {
    expect(describeError(new TypeError('falló'))).toBe('TypeError: falló');
    expect(errorHint(new TypeError('falló'))).toBeNull();
  });

  it('valores que no son errores', () => {
    expect(describeError('texto')).toBe('texto');
    expect(describeError(42)).toBe('Error desconocido');
    expect(errorHint(42)).toBeNull();
  });
});

describe('verdict', () => {
  it('iguales, distintas y con una lectura faltante', () => {
    const a = new Uint8Array([7, 7]);
    expect(verdict(a, new Uint8Array([7, 7]))).toBe('equal');
    expect(verdict(a, new Uint8Array([7, 8]))).toBe('different');
    expect(verdict(a, null)).toBe('pending');
    expect(verdict(null, null)).toBe('pending');
    expect(verdictText('equal')).toMatch(/funciona/);
  });
});

describe('toBytes', () => {
  it('copia un ArrayBuffer y una vista parcial', () => {
    const buf = new Uint8Array([1, 2, 3, 4]).buffer;
    const copy = toBytes(buf);
    expect(Array.from(copy)).toEqual([1, 2, 3, 4]);
    expect(copy.buffer).not.toBe(buf);
    expect(Array.from(toBytes(new Uint8Array(buf, 1, 2)))).toEqual([2, 3]);
  });
});
