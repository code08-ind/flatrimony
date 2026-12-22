import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env.js';
import { tasksFor } from '../src/schedule.js';
import { eventUuid, posthogSender, type UsageEvent } from '../src/tasks/analytics.js';

const event: UsageEvent = {
  uuid: eventUuid('swipe', 's1', 'u1'),
  event: 'swipe',
  userId: 'u1',
  at: new Date('2026-12-01T10:00:00.000Z'),
  properties: { action: 'like' },
};

function sender(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const send = posthogSender({
    key: 'phc_test',
    host: 'https://eu.i.posthog.com',
    now: () => new Date('2026-12-01T10:05:00.000Z'),
    fetch: (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch,
  });
  return { send, calls };
}

describe('usage events for PostHog', () => {
  it('sends the event, the id, the time and its properties, without a person profile', async () => {
    const { send, calls } = sender(200, { results: { [event.uuid]: { result: 'ok' } } });
    expect(await send([event])).toEqual({ stored: 1, dropped: 0 });
    expect(calls[0]!.url).toBe('https://eu.i.posthog.com/i/v1/analytics/events');
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer phc_test');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      created_at: '2026-12-01T10:05:00.000Z',
      batch: [
        {
          event: 'swipe',
          uuid: event.uuid,
          distinct_id: 'u1',
          timestamp: '2026-12-01T10:00:00.000Z',
          options: { process_person_profile: false },
          properties: { action: 'like', $geoip_disable: true },
        },
      ],
    });
  });

  it('counts refused events; fails (to try again) when PostHog is down or stored only some', async () => {
    expect(await sender(200, { results: { a: { result: 'drop' } } }).send([event])).toEqual({
      stored: 0,
      dropped: 1,
    });
    await expect(sender(401, { error: 'x' }).send([event])).rejects.toThrow('PostHog answered 401');
    await expect(
      sender(200, { results: { a: { result: 'retry' } } }).send([event]),
    ).rejects.toThrow();
  });

  it('gives the same thing the same valid uuid', () => {
    expect(event.uuid).toBe(eventUuid('swipe', 's1', 'u1'));
    expect(event.uuid).not.toBe(eventUuid('swipe', 's1', 'u2'));
    expect(event.uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('runs only with a project key', () => {
    const runs = (extra: Record<string, string>) =>
      tasksFor(loadEnv({ DATABASE_URL: 'postgres://d', ...extra })).tasks.tick.some(
        (t) => t.name === 'analytics.send',
      );
    expect(runs({})).toBe(false);
    expect(runs({ POSTHOG_KEY: '' })).toBe(false);
    expect(runs({ POSTHOG_KEY: 'phc_abc123' })).toBe(true);
    // A personal key reads everything in the account: never here.
    expect(() => loadEnv({ DATABASE_URL: 'postgres://d', POSTHOG_KEY: 'phx_abc123' })).toThrow(
      'POSTHOG_KEY',
    );
  });
});
