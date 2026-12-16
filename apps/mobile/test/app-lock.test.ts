import { describe, expect, it } from 'vitest';
import { APP_LOCK_GRACE_MS, lockOnReturn, lockOnStart } from '../src/appLock/logic';

describe('app lock (docs/01: optional PIN or biometric lock)', () => {
  const base = { enabled: true, signedIn: true, now: 1_000_000 };

  it('locks on return only after more than a minute away', () => {
    expect(lockOnReturn({ ...base, backgroundedAt: base.now - APP_LOCK_GRACE_MS - 1 })).toBe(true);
    expect(lockOnReturn({ ...base, backgroundedAt: base.now - APP_LOCK_GRACE_MS })).toBe(false);
    expect(lockOnReturn({ ...base, backgroundedAt: base.now - 5_000 })).toBe(false);
  });

  it('never locks when it is off, nobody is signed in, or the app never left', () => {
    const away = base.now - 10 * 60_000;
    expect(lockOnReturn({ ...base, enabled: false, backgroundedAt: away })).toBe(false);
    expect(lockOnReturn({ ...base, signedIn: false, backgroundedAt: away })).toBe(false);
    expect(lockOnReturn({ ...base, backgroundedAt: null })).toBe(false);
  });

  it('locks on start only when on and signed in', () => {
    expect(lockOnStart(true, true)).toBe(true);
    expect(lockOnStart(true, false)).toBe(false);
    expect(lockOnStart(false, true)).toBe(false);
  });
});
