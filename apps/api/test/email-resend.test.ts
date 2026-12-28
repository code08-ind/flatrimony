import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env.js';
import { emailVerificationMessage } from '../src/modules/verification/email-message.js';

describe('email settings', () => {
  it('EMAIL_PROVIDER=resend needs the key and sender', () => {
    const base = { NODE_ENV: 'test', EMAIL_PROVIDER: 'resend' };
    expect(() => loadEnv(base)).toThrow(/RESEND_API_KEY and EMAIL_FROM/);
    expect(() => loadEnv({ ...base, RESEND_API_KEY: 'k' })).toThrow(/EMAIL_FROM/);
    const env = loadEnv({ ...base, RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.test' });
    expect(env.EMAIL_PROVIDER).toBe('resend');
  });
});

describe('verification message bodies', () => {
  it.each(['en', 'hi'])('has text and escaped html in %s', (locale) => {
    const link = 'https://app.test/en/verify-email#token=abc_-1&x="<';
    const m = emailVerificationMessage({
      to: 'a@b.test',
      type: 'work_email',
      locale,
      link,
      idempotencyKey: 'k1',
    });
    expect(m.text).toContain(link);
    expect(m.html).toContain('&amp;x=&quot;&lt;');
    expect(m.html).not.toContain('<"');
    expect(m.idempotencyKey).toBe('k1');
  });
});
