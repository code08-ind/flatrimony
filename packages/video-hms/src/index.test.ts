import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { decodeRef, encodeRef, HmsError, hmsConfig, hmsProvider } from './index.js';

const ok = (body: unknown = {}) => new Response(JSON.stringify(body), { status: 200 });
const cfg = {
  accessKey: 'ak',
  appSecret: randomBytes(16).toString('hex'),
  templateId: 'tpl1',
  subdomain: 'flatrimony',
  now: () => 1_700_000_000_000,
};
const ROOM = '6316d5cfae8c4271df5d0554';
type Call = { url: string; init: RequestInit };
const withFetch = (impl: (c: Call) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const c = { url: String(url), init: init! };
    calls.push(c);
    return impl(c);
  });
  return { calls, p: hmsProvider({ ...cfg, fetch: fetchMock as unknown as typeof fetch }) };
};
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());

describe('100ms video provider', () => {
  it('creates a room without recording and no room code', async () => {
    const { calls, p } = withFetch(() => ok({ id: ROOM }));
    const { roomRef } = await p.createRoom(30);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.100ms.live/v2/rooms');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({
      template_id: 'tpl1',
      recording_info: { enabled: false },
      max_duration_seconds: 1800,
    });
    const [h, b, sig] = (calls[0]!.init.headers as Record<string, string>)
      .authorization!.replace('Bearer ', '')
      .split('.');
    expect(sig).toBe(createHmac('sha256', cfg.appSecret).update(`${h}.${b}`).digest('base64url'));
    expect(claims(`${h}.${b}.${sig}`)).toMatchObject({
      access_key: 'ak',
      type: 'management',
      version: 2,
      exp: 1_700_000_300,
    });
    expect(roomRef).not.toMatch(/\d{10}/);
    expect(decodeRef(roomRef)).toBe(ROOM);
  });

  it('gives each member their own auth-token link, with no personal data', async () => {
    const { p } = withFetch(() => ok());
    const roomRef = encodeRef(ROOM);
    const a = new URL(await p.joinUrl(roomRef, 'user-a'));
    const b = new URL(await p.joinUrl(roomRef, 'user-b'));
    expect(a.origin).toBe('https://flatrimony.app.100ms.live');
    expect(a.pathname).toBe(`/preview/${ROOM}/guest`);
    const ta = claims(a.searchParams.get('auth_token')!);
    const tb = claims(b.searchParams.get('auth_token')!);
    expect(ta).toMatchObject({ type: 'app', room_id: ROOM, role: 'guest', version: 2 });
    expect(ta.exp - ta.iat).toBe(35 * 60);
    expect(ta.user_id).not.toBe(tb.user_id);
    expect(JSON.stringify(ta)).not.toContain('user-a');
    expect(a.toString()).not.toMatch(/user-a/);
    await expect(p.joinUrl('!!', 'u')).rejects.toBeInstanceOf(HmsError);
  });

  it('ends the session (locked) then disables the room', async () => {
    const { calls, p } = withFetch(() => ok());
    await p.closeRoom(encodeRef(ROOM));
    expect(calls.map((c) => c.url)).toEqual([
      `https://api.100ms.live/v2/active-rooms/${ROOM}/end-room`,
      `https://api.100ms.live/v2/rooms/${ROOM}`,
    ]);
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ lock: true });
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ enabled: false });
    await p.closeRoom('!!'); // not ours: nothing to close
    expect(calls).toHaveLength(2);
  });

  it('treats only "no active session" as fine when closing', async () => {
    for (const status of [400, 404]) {
      const { calls, p } = withFetch((c) =>
        c.url.includes('end-room') ? new Response('{}', { status }) : ok(),
      );
      await p.closeRoom(encodeRef(ROOM));
      expect(calls).toHaveLength(2); // still disabled
    }
    const bad = withFetch((c) =>
      c.url.includes('end-room') ? new Response('{}', { status: 500 }) : ok(),
    );
    await expect(bad.p.closeRoom(encodeRef(ROOM))).rejects.toMatchObject({ status: 500 });
    expect(bad.calls).toHaveLength(1); // left open for a retry
    const noDisable = withFetch((c) =>
      c.url.includes('end-room') ? ok() : new Response('{}', { status: 403 }),
    );
    await expect(noDisable.p.closeRoom(encodeRef(ROOM))).rejects.toMatchObject({ status: 403 });
    const down = hmsProvider({
      ...cfg,
      fetch: (async () => {
        throw new TypeError('network');
      }) as unknown as typeof fetch,
    });
    await expect(down.closeRoom(encodeRef(ROOM))).rejects.toMatchObject({
      name: 'HmsError',
      status: 0,
    });
  });

  it('fails room creation on a vendor error, a missing id or a broken body', async () => {
    for (const impl of [
      () => new Response('{}', { status: 500 }),
      () => ok({}),
      () => new Response('nope', { status: 200 }),
    ]) {
      await expect(withFetch(impl).p.createRoom(30)).rejects.toBeInstanceOf(HmsError);
    }
    const aborted = new AbortController();
    aborted.abort();
    const real = hmsProvider({
      ...cfg,
      fetch: ((_u: string, i: RequestInit) =>
        i.signal!.aborted ? Promise.reject(new Error('aborted')) : Promise.resolve(ok())) as never,
    });
    await expect(real.createRoom(30, aborted.signal)).rejects.toMatchObject({ status: 0 });
  });

  it('round-trips a room ref', () => {
    expect(decodeRef(encodeRef(ROOM))).toBe(ROOM);
    expect(decodeRef('a~b')).toBeNull();
  });

  it('reads its settings from the environment, all required', () => {
    expect(() => hmsConfig({})).toThrow(/HMS_/);
    expect(
      hmsConfig({
        HMS_ACCESS_KEY: 'a',
        HMS_APP_SECRET: 'b',
        HMS_TEMPLATE_ID: 'c',
        HMS_SUBDOMAIN: 'd',
        HMS_ROLE: 'host',
      }),
    ).toMatchObject({ role: 'host', subdomain: 'd' });
  });
});
