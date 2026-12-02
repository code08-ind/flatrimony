import { describe, expect, it } from 'vitest';
import { createFieldCipher, ephemeralFieldKey, parseFieldKey } from './index.js';

const key = Buffer.alloc(32, 7);
const raw = `v1:${key.toString('base64')}`;

describe('field encryption', () => {
  it('reads a v1 key and refuses anything else', () => {
    expect(parseFieldKey(raw).equals(key)).toBe(true);
    expect(parseFieldKey(` ${raw}\n`).equals(key)).toBe(true);
    expect(() => parseFieldKey('v2:abc=')).toThrow(/v1:/);
    expect(() => parseFieldKey(`v1:${Buffer.alloc(16).toString('base64')}`)).toThrow(/32 bytes/);
    expect(() => createFieldCipher(Buffer.alloc(16))).toThrow(/32 bytes/);
  });

  it('round-trips, with a fresh iv each time, in the stored layout', () => {
    const c = createFieldCipher(key);
    const a = c.encrypt('+919876543210', 'user-1');
    const b = c.encrypt('+919876543210', 'user-1');
    expect(a.equals(b)).toBe(false);
    expect(a[0]).toBe(1);
    expect(a.length).toBe(1 + 12 + '+919876543210'.length + 16);
    expect(c.decrypt(a, 'user-1')).toBe('+919876543210');
    expect(c.decrypt(c.encrypt('नमस्ते'))).toBe('नमस्ते');
  });

  it('fails for another row, another key, a changed byte or an unknown format', () => {
    const c = createFieldCipher(key);
    const stored = c.encrypt('secret', 'user-1');
    expect(() => c.decrypt(stored, 'user-2')).toThrow();
    expect(() => createFieldCipher(ephemeralFieldKey()).decrypt(stored, 'user-1')).toThrow();
    const changed = Buffer.from(stored);
    changed[14] = changed[14]! ^ 1;
    expect(() => c.decrypt(changed, 'user-1')).toThrow();
    expect(() => c.decrypt(Buffer.from([2, ...stored.subarray(1)]), 'user-1')).toThrow(/format/);
    expect(() => c.decrypt(Buffer.alloc(10), 'user-1')).toThrow(/format/);
  });
});
