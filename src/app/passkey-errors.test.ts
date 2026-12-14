import { describe, expect, it } from 'vitest';
import { PrfUnavailableError, isPasskeyCancel, toBytes } from './passkey-errors';

describe('isPasskeyCancel', () => {
  it('NotAllowedError y AbortError son cancelaciones; lo demás no', () => {
    expect(isPasskeyCancel(new DOMException('no', 'NotAllowedError'))).toBe(true);
    expect(isPasskeyCancel(new DOMException('no', 'AbortError'))).toBe(true);
    expect(isPasskeyCancel(new DOMException('no', 'InvalidStateError'))).toBe(false);
    expect(isPasskeyCancel(new PrfUnavailableError())).toBe(false);
    expect(isPasskeyCancel('NotAllowedError')).toBe(false);
  });
});

describe('toBytes', () => {
  it('copia un ArrayBuffer y una vista parcial', () => {
    const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
    const copy = toBytes(buffer);
    expect(Array.from(copy)).toStrictEqual([1, 2, 3, 4]);
    expect(copy.buffer).not.toBe(buffer);
    expect(Array.from(toBytes(new Uint8Array(buffer, 1, 2)))).toStrictEqual([2, 3]);
  });
});
