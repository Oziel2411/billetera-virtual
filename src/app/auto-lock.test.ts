import { describe, expect, it } from 'vitest';
import { AutoLockPolicy } from './auto-lock';

function setup() {
  let t = 1_000_000;
  const policy = new AutoLockPolicy({ now: () => t });
  return {
    policy,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const SEC = 1000;
const MIN = 60 * SEC;

describe('AutoLockPolicy', () => {
  it('idle de 4:59 no bloquea y de 5:00 sí', () => {
    const { policy, advance } = setup();
    advance(5 * MIN - SEC);
    expect(policy.isIdleExpired()).toBe(false);
    advance(SEC);
    expect(policy.isIdleExpired()).toBe(true);
  });

  it('la actividad resetea el idle', () => {
    const { policy, advance } = setup();
    advance(4 * MIN);
    policy.recordActivity();
    advance(4 * MIN);
    expect(policy.isIdleExpired()).toBe(false);
    advance(MIN);
    expect(policy.isIdleExpired()).toBe(true);
  });

  it('oculta 59 s no bloquea y 61 s sí', () => {
    const a = setup();
    a.policy.markHidden();
    a.advance(59 * SEC);
    expect(a.policy.markVisible()).toBe(false);

    const b = setup();
    b.policy.markHidden();
    b.advance(61 * SEC);
    expect(b.policy.markVisible()).toBe(true);
  });

  it('al volver también bloquea si el idle venció estando oculta', () => {
    const { policy, advance } = setup();
    advance(4 * MIN);
    policy.markHidden();
    advance(59 * SEC + 2 * SEC);
    expect(policy.markVisible()).toBe(true);
  });

  it('markVisible sin markHidden previo no bloquea', () => {
    const { policy } = setup();
    expect(policy.markVisible()).toBe(false);
  });
});
