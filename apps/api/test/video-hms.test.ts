import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/env.js';
import {
  decodeRef,
  encodeRef,
  hmsConfig,
  hmsVideoProvider,
} from '../src/modules/video-tours/hms.js';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const cfg = {
  accessKey: 'ak',
  appSecret: 'secret',
  templateId: 'tpl1',
  subdomain: 'flatrimony',
  now: () => 1_700_000_000_000,
};

describe('100ms video provider', () => {
  it('creates a room without recording and one role code, and joins by the Prebuilt link', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      return String(url).endsWith('/rooms')
        ? ok({ id: '6316d5cfae8c4271df5d0554' })
        : ok({ code: 'abc-defg-hij', role: 'guest' });
    });
    const p = hmsVideoProvider({ ...cfg, fetch: fetchMock as unknown as typeof fetch });
    const { roomRef } = await p.createRoom(30);
    expect(calls[0]!.url).toBe('https://api.100ms.live/v2/rooms');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({
      template_id: 'tpl1',
      recording_info: { enabled: false },
      max_duration_seconds: 1800,
    });
    expect(calls[1]!.url).toBe(
      'https://api.100ms.live/v2/room-codes/room/6316d5cfae8c4271df5d0554/role/guest',
    );
    // A signed HS256 management token.
    const [h, b, sig] = (calls[0]!.init.headers as Record<string, string>)
      .authorization!.replace('Bearer ', '')
      .split('.');
    expect(sig).toBe(createHmac('sha256', 'secret').update(`${h}.${b}`).digest('base64url'));
    expect(JSON.parse(Buffer.from(b!, 'base64url').toString())).toMatchObject({
      access_key: 'ak',
      type: 'management',
      version: 2,
      exp: 1_700_000_300,
    });
    expect(roomRef).not.toMatch(/\d{10}/);
    expect(await p.joinUrl(roomRef, 'user-1')).toBe(
      'https://flatrimony.app.100ms.live/meeting/abc-defg-hij',
    );
  });

  it('ends the session (locked) and disables the room when closed', async () => {
    const urls: string[] = [];
    const bodies: unknown[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url));
      bodies.push(JSON.parse(String(init!.body)));
      // No live session: the end call fails, the room is disabled anyway.
      return String(url).includes('end-room') ? new Response('{}', { status: 404 }) : ok({});
    });
    const p = hmsVideoProvider({ ...cfg, fetch: fetchMock as unknown as typeof fetch });
    await p.closeRoom(encodeRef('0123456789abcdef01234567', 'abc-defg-hij'));
    expect(urls).toEqual([
      'https://api.100ms.live/v2/active-rooms/0123456789abcdef01234567/end-room',
      'https://api.100ms.live/v2/rooms/0123456789abcdef01234567',
    ]);
    expect(bodies[0]).toMatchObject({ lock: true });
    expect(bodies[1]).toEqual({ enabled: false });
    await p.closeRoom('garbage'); // nothing to close
    expect(urls).toHaveLength(2);
  });

  it('answers upstream.unavailable when the vendor fails, and tidies a half-made room', async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      if (String(url).endsWith('/rooms')) return ok({ id: 'room1' });
      if (String(url).includes('/room-codes/')) return new Response('{}', { status: 500 });
      return ok({});
    });
    const p = hmsVideoProvider({ ...cfg, fetch: fetchMock as unknown as typeof fetch });
    await expect(p.createRoom(30)).rejects.toMatchObject({ code: 'upstream.unavailable' });
    expect(urls.at(-1)).toBe('https://api.100ms.live/v2/rooms/room1');

    const down = hmsVideoProvider({
      ...cfg,
      fetch: (async () => {
        throw new TypeError('network');
      }) as unknown as typeof fetch,
    });
    await expect(down.createRoom(30)).rejects.toMatchObject({ code: 'upstream.unavailable' });
    const noId = hmsVideoProvider({
      ...cfg,
      fetch: (async () => ok({})) as unknown as typeof fetch,
    });
    await expect(noId.createRoom(30)).rejects.toMatchObject({ code: 'upstream.unavailable' });
    const badJson = hmsVideoProvider({
      ...cfg,
      fetch: (async () => new Response('nope', { status: 200 })) as unknown as typeof fetch,
    });
    await expect(badJson.createRoom(30)).rejects.toMatchObject({ code: 'upstream.unavailable' });
    await expect(noId.joinUrl('garbage', 'u')).rejects.toMatchObject({
      code: 'upstream.unavailable',
    });
  });

  it('round-trips a room ref and refuses a malformed one', () => {
    expect(decodeRef(encodeRef('627cda81ab4f3b56a077dc33', 'a-b-c'))).toEqual({
      roomId: '627cda81ab4f3b56a077dc33',
      code: 'a-b-c',
    });
    expect(decodeRef('a~b~c')).toBeNull();
    expect(decodeRef('nope')).toBeNull();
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

  it('env: hms needs its settings, and production still refuses the mock', () => {
    const base = { APP_ENV: 'local', VIDEO_PROVIDER: 'hms' };
    expect(() => loadEnv(base as never)).toThrow(/HMS_ACCESS_KEY/);
    expect(() => loadEnv({ APP_ENV: 'production', VIDEO_PROVIDER: 'mock' } as never)).toThrow();
  });
});
