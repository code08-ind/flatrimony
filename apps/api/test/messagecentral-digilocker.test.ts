import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/env.js';
import {
  messageCentralDigiLockerProvider,
  normaliseDob,
} from '../src/modules/verification/messagecentral.js';
import { DigiLockerUnavailable } from '../src/modules/verification/provider.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Answers in order; records each request. */
function fakeFetch(...answers: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const a = answers.shift();
    if (!a) throw new Error('no more answers');
    if (a instanceof Error) throw a;
    return a;
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

const make = (f: typeof fetch, extra: object = {}) =>
  messageCentralDigiLockerProvider({
    apiKey: 'KEY',
    customerId: 'CUST',
    redirectionUrl: 'https://api.flatrimony.in/digilocker/return',
    fetchImpl: f,
    now: () => 1_000_000,
    ...extra,
  });

const SESSION = {
  api_status: 'SUCCESS',
  api_data: {
    api_data: { reference_id: 'abc123-ref', consent_url: 'https://digilocker.example/x' },
  },
};
const doc = (over: object = {}) => ({
  api_data: { api_data: { name: 'ASHA SHARMA', dob: '15-08-1998', gender: 'F', ...over } },
});
const status = (s: string) => json({ api_data: { api_data: { status: s } } });

describe('messageCentralDigiLockerProvider', () => {
  it('starts a session: documented endpoint, auth headers, an opaque digit-free reference', async () => {
    const f = fakeFetch(json(SESSION));
    const p = make(f.impl);
    const s = await p.start({ verificationId: 'v1' });
    expect(f.calls[0]!.url).toBe(
      'https://ekyc.messagecentral.com/ekycbusiness/api/v1/aadhaar/digilocker-url',
    );
    expect(f.calls[0]!.init.method).toBe('POST');
    expect(f.calls[0]!.init.headers).toMatchObject({
      api_key: 'Bearer KEY',
      customer_id: 'CUST',
      redirection_url: 'https://api.flatrimony.in/digilocker/return',
      company_name: 'Flatrimony',
    });
    expect(f.calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(s.redirectUrl).toBe('https://digilocker.example/x');
    expect(s.providerRef).toMatch(/^mc_[a-p]+$/); // no digits at all
    expect(s.expiresAt.getTime()).toBe(1_000_000 + 10 * 60_000);
    expect(p.pollsResult).toBe(true);
    expect(p.name).toBe('messagecentral');
  });

  it('refuses an answer without an https consent URL or a reference', async () => {
    for (const body of [
      {},
      { reference_id: 'r', consent_url: 'http://insecure.example' },
      { reference_id: 'r', consent_url: 'not a url' },
      { consent_url: 'https://x.example' },
    ])
      await expect(make(fakeFetch(json(body)).impl).start({ verificationId: 'v' })).rejects.toThrow(
        DigiLockerUnavailable,
      );
  });

  it('uses digilocker_request_id when there is no reference_id', async () => {
    const f = fakeFetch(
      json({ digilocker_request_id: 'req9', url: 'https://d.example/y' }),
      status('PENDING'),
    );
    const p = make(f.impl);
    const s = await p.start({ verificationId: 'v' });
    await p.result(s.providerRef);
    expect(f.calls[1]!.url).toContain('/aadhaar/url-status');
    expect(f.calls[1]!.init.headers).toMatchObject({ digilocker_request_id: 'req9' });
  });

  it('maps PENDING, EXPIRED and DENIED; keeps the member waiting on EXPIRED (our expiry rules)', async () => {
    const f = fakeFetch(json(SESSION), status('PENDING'), status('EXPIRED'), status('DENIED'));
    const p = make(f.impl, { minPollMs: 0 });
    const { providerRef } = await p.start({ verificationId: 'v' });
    expect(await p.result(providerRef)).toEqual({ state: 'pending' });
    expect(await p.result(providerRef)).toEqual({ state: 'pending' });
    expect(await p.result(providerRef)).toEqual({ state: 'failed', reason: 'user_cancelled' });
    expect(f.calls[1]!.init.headers).toMatchObject({ reference_id: 'abc123-ref' });
  });

  it('AUTHENTICATED: reads name, date of birth and gender only', async () => {
    const f = fakeFetch(
      json(SESSION),
      status('AUTHENTICATED'),
      json(doc({ address: 'SECRET ADDRESS', photo: 'https://photo', xml: 'https://xml' })),
    );
    const p = make(f.impl);
    const { providerRef } = await p.start({ verificationId: 'v' });
    const r = await p.result(providerRef);
    expect(f.calls[2]!.url).toContain('/aadhaar/get-document');
    expect(r).toMatchObject({
      state: 'consented',
      identity: { name: 'ASHA SHARMA', dateOfBirth: '1998-08-15', gender: 'female' },
    });
    if (r?.state !== 'consented') throw new Error('x');
    expect(JSON.stringify(r.identity)).not.toContain('SECRET');
    expect(r.identity.digilockerId).toMatch(/^mcfp-[0-9a-f]{40}$/);
  });

  it('the identity key is stable per person, ignores case and spacing, and prefers a DigiLocker id', async () => {
    const run = async (over: object) => {
      const f = fakeFetch(json(SESSION), status('AUTHENTICATED'), json(doc(over)));
      const p = make(f.impl);
      const { providerRef } = await p.start({ verificationId: 'v' });
      const r = await p.result(providerRef);
      return r?.state === 'consented' ? r.identity.digilockerId : null;
    };
    const a = await run({});
    expect(await run({ name: 'Asha  Sharma', dob: '1998-08-15', gender: 'Female' })).toBe(a);
    expect(await run({ name: 'ASHA SHARMA', dob: '1998-08-16' })).not.toBe(a);
    expect(await run({ digilocker_id: 'abcd-1234' })).toBe('dl-abcd-1234');
  });

  it('an unusable document fails the attempt (retryable), never throws', async () => {
    for (const over of [
      { name: '' },
      { dob: 'soon' },
      { dob: '31-02-1999' },
      { gender: 'x' },
      { name: 'A'.repeat(121) },
    ]) {
      const f = fakeFetch(json(SESSION), status('AUTHENTICATED'), json(doc(over)));
      const p = make(f.impl);
      const { providerRef } = await p.start({ verificationId: 'v' });
      expect(await p.result(providerRef)).toEqual({ state: 'failed', reason: 'provider_error' });
    }
  });

  it('maps vendor errors to DigiLockerUnavailable without leaking the body', async () => {
    const cases: (Response | Error)[] = [
      new Error('boom'),
      json({ message: 'phone 9999999999' }, 401),
      json({}, 500),
      new Response('<html>', { status: 200 }),
    ];
    for (const c of cases) {
      const err = await make(fakeFetch(c).impl)
        .start({ verificationId: 'v' })
        .catch((e: Error) => e);
      expect(err).toBeInstanceOf(DigiLockerUnavailable);
      expect((err as Error).message).not.toMatch(/9999999999|html/);
    }
    const f = fakeFetch(json(SESSION), status('WEIRD'));
    const p = make(f.impl);
    const { providerRef } = await p.start({ verificationId: 'v' });
    await expect(p.result(providerRef)).rejects.toThrow(DigiLockerUnavailable);
  });

  it('does not know foreign references, and throttles and shares calls per session', async () => {
    let t = 1_000_000;
    const f = fakeFetch(json(SESSION), status('PENDING'), status('PENDING'));
    const p = make(f.impl, { now: () => t });
    expect(await p.result('mock_xyz')).toBeNull();
    expect(await p.result('mc_zz')).toBeNull();
    expect(await p.result('mc_a')).toBeNull();
    const { providerRef } = await p.start({ verificationId: 'v' });
    await Promise.all([p.result(providerRef), p.result(providerRef)]);
    await p.result(providerRef); // within 3 s: cached
    expect(f.calls.length).toBe(2);
    t += 4_000;
    await p.result(providerRef);
    expect(f.calls.length).toBe(3);
  });

  it('a consented result is fetched once even when polls overlap', async () => {
    const f = fakeFetch(json(SESSION), status('AUTHENTICATED'), json(doc()));
    const p = make(f.impl);
    const { providerRef } = await p.start({ verificationId: 'v' });
    const [a, b] = await Promise.all([p.result(providerRef), p.result(providerRef)]);
    expect(a).toEqual(b);
    expect(f.calls.filter((c) => c.url.includes('get-document')).length).toBe(1);
  });
});

describe('review follow-ups', () => {
  const run = async (over: object) => {
    const f = fakeFetch(json(SESSION), status('AUTHENTICATED'), json(doc(over)));
    const p = make(f.impl);
    const { providerRef } = await p.start({ verificationId: 'v' });
    return p.result(providerRef);
  };
  it('keeps non-Latin names apart and refuses a name with no letters', async () => {
    const a = await run({ name: 'आशा शर्मा' });
    const b = await run({ name: 'राहुल वर्मा' });
    if (a?.state !== 'consented' || b?.state !== 'consented') throw new Error('x');
    expect(a.identity.digilockerId).not.toBe(b.identity.digilockerId);
    expect(await run({ name: '... 123' })).toEqual({ state: 'failed', reason: 'provider_error' });
  });
  it('refuses Aadhaar-shaped or numeric ids even though a prefix would hide them', async () => {
    for (const id of ['1234 5678 9012', '123456789012', '1234567890', 'bad id!'])
      expect(await run({ digilocker_id: id })).toEqual({
        state: 'failed',
        reason: 'provider_error',
      });
  });
  it('caches an outage for the throttle window', async () => {
    const f = fakeFetch(json(SESSION), json({}, 500));
    const p = make(f.impl);
    const { providerRef } = await p.start({ verificationId: 'v' });
    await expect(p.result(providerRef)).rejects.toThrow(DigiLockerUnavailable);
    await expect(p.result(providerRef)).rejects.toThrow(DigiLockerUnavailable);
    expect(f.calls.length).toBe(2);
  });
  it('ends the attempt when an unknown status repeats, logging only its name', async () => {
    const f = fakeFetch(json(SESSION), status('Odd 9999999999'), status('ODD'), status('ODD'));
    const p = make(f.impl, { minPollMs: 0 });
    const { providerRef } = await p.start({ verificationId: 'v' });
    const err = await p.result(providerRef).catch((e: Error) => e);
    expect((err as Error).message).toBe('message central answered unknown status ODD');
    await expect(p.result(providerRef)).rejects.toThrow(DigiLockerUnavailable);
    expect(await p.result(providerRef)).toEqual({ state: 'failed', reason: 'provider_error' });
  });
});

describe('normaliseDob', () => {
  it('accepts DD-MM-YYYY, DD/MM/YYYY and YYYY-MM-DD; refuses impossible dates', () => {
    expect(normaliseDob('15-08-1998')).toBe('1998-08-15');
    expect(normaliseDob('15/08/1998')).toBe('1998-08-15');
    expect(normaliseDob('1998-08-15T00:00:00Z')).toBe('1998-08-15');
    expect(normaliseDob('30-02-1998')).toBeNull();
    expect(normaliseDob('x')).toBeNull();
  });
});

describe('env for DIGILOCKER_PROVIDER=messagecentral', () => {
  const base = { NODE_ENV: 'test', DIGILOCKER_PROVIDER: 'messagecentral' };
  it('needs the key, the customer id and the public URL', () => {
    expect(() => loadEnv(base)).toThrow(/MESSAGE_CENTRAL_EKYC_API_KEY/);
    expect(() =>
      loadEnv({
        ...base,
        MESSAGE_CENTRAL_EKYC_API_KEY: 'k',
        MESSAGE_CENTRAL_EKYC_CUSTOMER_ID: 'c',
      }),
    ).toThrow(/PUBLIC_API_URL/);
    expect(() =>
      loadEnv({
        ...base,
        MESSAGE_CENTRAL_EKYC_API_KEY: 'k',
        MESSAGE_CENTRAL_EKYC_CUSTOMER_ID: 'c',
        PUBLIC_API_URL: 'https://api.flatrimony.in',
      }),
    ).not.toThrow();
  });
  it('production still refuses the mock', () => {
    expect(() => loadEnv({ APP_ENV: 'production', NODE_ENV: 'production' })).toThrow();
  });
});
