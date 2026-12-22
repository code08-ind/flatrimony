import { describe, expect, it } from 'vitest';
import { cleanErrorEvent, cleanErrorText } from './error-reports.js';

describe('cleanErrorText', () => {
  it.each([
    ['a phone number', 'no user +919812345678 found', '9812345678'],
    ['a spaced phone number', 'call 98123 45678 now', '45678'],
    ['an email', 'bounce for asha.k@example.com', 'asha'],
    ['a one-time code', 'code 482913 expired', '482913'],
    ['a session token', 'bad token eyJhbGciOi.eyJzdWIiOi.c2lnbmF0', 'c2lnbmF0'],
    ['an authorization header', 'sent Bearer abc.def-ghi', 'abc.def'],
    ['coordinates', 'point 28.495012, 77.089034 outside', '28.495'],
    ['a URL query', 'GET https://api.example.com/v1/places?q=my+office failed', 'office'],
    ['a path fragment', 'at /en/s#t=secret', 'secret'],
    ['a failing row', 'Failing row contains (1, Asha, 1998-08-15).\nmore', 'Asha'],
    ['a duplicate key value', 'Key (phone)=(+919812345678) already exists', '9812345678'],
    ['quoted JSON input', 'Unexpected token h, "hello there" is not valid JSON', 'hello'],
    ['a long key', `key ${'aB3_'.repeat(12)} refused`, 'aB3_aB3_'],
  ])('removes %s', (_name, text, secret) => {
    expect(cleanErrorText(text)).not.toContain(secret);
  });

  it('keeps what is needed to find the error', () => {
    const text =
      "Cannot read properties of undefined (reading 'id') in stay 6f1c2a90-1234-4321-8765-123456789012 after 5000 ms, status 503";
    expect(cleanErrorText(text)).toBe(text);
    expect(cleanErrorText('x'.repeat(39))).toHaveLength(39);
  });

  it('is bounded', () => {
    expect(cleanErrorText('a b '.repeat(5000)).length).toBeLessThanOrEqual(500);
  });
});

describe('cleanErrorEvent', () => {
  const cleaned = cleanErrorEvent({
    event_id: 'e1',
    level: 'error',
    server_name: 'Ashas-Laptop',
    user: { id: 'u1', ip_address: '203.0.113.9', email: 'asha@example.com' },
    extra: { body: 'hi, my flat is 12B' },
    tags: { service: 'api', note: 'from +919812345678' },
    request: {
      method: 'POST',
      url: 'https://x.test/a?token=t0ken',
      headers: { cookie: 'session' },
      data: { message: 'hello' },
    },
    contexts: {
      device: { model: 'Pixel 8', name: "Asha's phone", id: 'device-1' },
      culture: { timezone: 'Asia/Kolkata' },
    },
    exception: {
      values: [
        {
          type: 'Error',
          value: 'failed for asha@example.com',
          stacktrace: {
            frames: [
              { function: 'send', lineno: 4, vars: { phone: '98' }, context_line: 'secret()' },
            ],
          },
        },
      ],
    },
    breadcrumbs: [
      { category: 'ui.click', message: 'button "Asha, 28"' },
      { category: 'console', message: 'hello' },
      {
        category: 'fetch',
        data: { method: 'GET', url: '/v1/me?x=1', status_code: 500, body: 'b' },
      },
    ],
    somethingNew: 'value',
  } as Record<string, unknown>);

  it('keeps the error, its place in the code and the safe tags', () => {
    expect(cleaned).toMatchObject({
      event_id: 'e1',
      level: 'error',
      tags: { service: 'api', note: 'from [number]' },
      request: { method: 'POST', url: 'https://x.test/a' },
      contexts: { device: { model: 'Pixel 8' } },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'failed for [email]',
            stacktrace: { frames: [{ function: 'send', lineno: 4 }] },
          },
        ],
      },
      breadcrumbs: [
        { category: 'fetch', data: { method: 'GET', url: '/v1/me', status_code: 500 } },
      ],
    });
  });

  it('drops the person, the request content and anything unknown', () => {
    const sent = JSON.stringify(cleaned);
    for (const secret of [
      'Asha',
      'asha@',
      '203.0.113.9',
      '12B',
      'cookie',
      'hello',
      'device-1',
      'Kolkata',
      'secret()',
      'vars',
      't0ken',
      'somethingNew',
    ])
      expect(sent).not.toContain(secret);
  });

  it('accepts an almost empty event', () => {
    expect(cleanErrorEvent({})).toEqual({});
    expect(cleanErrorEvent({ exception: { values: [{ type: 'E' }] }, breadcrumbs: [1] })).toEqual({
      exception: { values: [{ type: 'E' }] },
      breadcrumbs: [],
    });
  });
});
