import { describe, expect, it } from 'vitest';
import { JoinWaitlistRequest, parseWaitlistContact } from './schemas/waitlist.js';

describe('parseWaitlistContact', () => {
  it('reads Indian mobiles in common forms as +91…', () => {
    for (const raw of ['9876543210', '+91 98765 43210', '91-98765-43210', '(98765) 43210'])
      expect(parseWaitlistContact(raw)).toEqual({ kind: 'phone', value: '+919876543210' });
  });
  it('reads email addresses, domain in lower case', () => {
    expect(parseWaitlistContact(' Asha@Example.COM ')).toEqual({
      kind: 'email',
      value: 'Asha@example.com',
    });
  });
  it('refuses anything else', () => {
    for (const raw of ['12345', '5876543210', '+1 415 555 0100', 'asha@', '', 'not a contact'])
      expect(parseWaitlistContact(raw)).toBeNull();
  });
});

describe('JoinWaitlistRequest', () => {
  const ok = {
    contact: '9876543210',
    persona: 'student',
    areaSlug: null,
    budget: null,
    locale: 'hi',
  };
  it('accepts a minimal entry', () => {
    expect(JoinWaitlistRequest.safeParse(ok).success).toBe(true);
  });
  it('refuses a bad contact, persona, band or extra field', () => {
    for (const bad of [
      { ...ok, contact: 'nope' },
      { ...ok, persona: 'broker' },
      { ...ok, budget: 'cheap' },
      { ...ok, extra: 1 },
    ])
      expect(JoinWaitlistRequest.safeParse(bad).success).toBe(false);
  });
});
