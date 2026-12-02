import { describe, expect, it } from 'vitest';
import { EXPO_BATCH, expoPushSender, mockPushSender, type PushMessage } from '../src/push.js';
import { istClock, pushTitle } from '../src/tasks/notifications.js';

const msg = (n: number): PushMessage => ({
  to: `ExponentPushToken[${n}]`,
  title: 'Hi',
  data: {},
  channelId: 'matches',
  priority: 'normal',
});

describe('Expo push', () => {
  it('sends in batches of 100 and reads each ticket', async () => {
    const calls: { body: unknown[]; auth: string | undefined }[] = [];
    const sender = expoPushSender({
      accessToken: 'test-access',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as unknown[];
        calls.push({ body, auth: (init.headers as Record<string, string>).authorization });
        return new Response(
          JSON.stringify({
            data: body.map((_m, i) =>
              i === 1
                ? { status: 'error', details: { error: 'DeviceNotRegistered' } }
                : i === 2
                  ? { status: 'error', details: { error: 'MessageRateExceeded' } }
                  : { status: 'ok', id: 'x' },
            ),
          }),
          { status: 200 },
        );
      },
    });
    const out = await sender.send(Array.from({ length: EXPO_BATCH + 3 }, (_v, i) => msg(i)));
    expect(calls.map((c) => c.body.length)).toEqual([EXPO_BATCH, 3]);
    expect(calls[0]!.auth).toBe('Bearer test-access');
    expect(out.slice(0, 3)).toEqual(['ok', 'unregistered', 'error']);
    expect(out).toHaveLength(EXPO_BATCH + 3);
  });

  it('a failed request is an error for each of its messages', async () => {
    const down = expoPushSender({ fetchImpl: async () => new Response('nope', { status: 503 }) });
    expect(await down.send([msg(1), msg(2)])).toEqual(['error', 'error']);
    const thrown = expoPushSender({
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });
    expect(await thrown.send([msg(1)])).toEqual(['error']);
    const mock = mockPushSender();
    expect(await mock.send([msg(1)])).toEqual(['ok']);
    expect(mock.sent).toHaveLength(1);
  });
});

describe('push wording and time', () => {
  it('reads the clock in India time', () => {
    expect(istClock(Date.parse('2026-12-02T18:00:00Z'))).toBe('23:30');
    expect(istClock(Date.parse('2026-12-02T06:30:00Z'))).toBe('12:00');
  });

  it("titles in the member's language; a chat's names the sender, never the message", () => {
    const base = { params: {}, sender_name: null };
    expect(
      pushTitle({
        ...base,
        type: 'match.created',
        title_key: 'notifications.match.created',
        locale: 'en',
      }),
    ).toBe("It's a Rishta! You have a new match.");
    expect(
      pushTitle({
        ...base,
        type: 'message.received',
        title_key: 'notifications.message.received',
        locale: 'en',
        sender_name: 'Meera',
      }),
    ).toBe('New message from Meera');
    expect(
      pushTitle({ ...base, type: 'x.y', title_key: 'notifications.no.suchKey', locale: 'en' }),
    ).toBe('Flatrimony');
  });
});
