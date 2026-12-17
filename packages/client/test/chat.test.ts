import { describe, expect, it } from 'vitest';
import type { MatchSummary, Message } from '@flatrimony/shared';
import {
  blockerNotice,
  mergeMessages,
  newestUnreadFromOther,
  previewOf,
  queuedPhotoProblem,
  receiptOf,
  rishtaSections,
  sendProblem,
  settlePending,
} from '../src/chat.js';

const ME = '00000000-0000-4000-8000-00000000000a';
const THEM = '00000000-0000-4000-8000-00000000000b';

const msg = (id: string, createdAt: string, over: Partial<Message> = {}): Message => ({
  id: `00000000-0000-4000-8000-0000000000${id}`,
  matchId: '00000000-0000-4000-8000-000000000001',
  senderId: ME,
  kind: 'text',
  body: id,
  metadata: {},
  createdAt,
  deliveredAt: null,
  readAt: null,
  deleted: false,
  warning: false,
  masked: false,
  clientId: null,
  ...over,
});

describe('messages', () => {
  it('merge newest first, a newer copy replacing the older one', () => {
    const a = msg('a1', '2026-12-01T10:00:00.000001Z');
    const b = msg('b1', '2026-12-01T10:00:01.000000Z');
    const readA = { ...a, deliveredAt: 'x', readAt: 'y' };
    const merged = mergeMessages([a], [b, readA]);
    expect(merged.map((m) => m.id)).toEqual([b.id, a.id]);
    expect(merged[1]!.readAt).toBe('y');
  });

  it('a late, older copy never takes a receipt back', () => {
    const read = msg('a1', '1', { deliveredAt: 't', readAt: 't' });
    const stale = msg('a1', '1', { deliveredAt: 't' });
    expect(mergeMessages([read], [stale])[0]!.readAt).toBe('t');
    expect(mergeMessages([stale], [read])[0]!.readAt).toBe('t');
  });

  it('receipts: sent, delivered, read', () => {
    const m = msg('a1', '2026-12-01T10:00:00Z');
    expect(receiptOf(m)).toBe('sent');
    expect(receiptOf({ ...m, deliveredAt: 't' })).toBe('delivered');
    expect(receiptOf({ ...m, deliveredAt: 't', readAt: 't' })).toBe('read');
  });

  it('the newest unread message from the other member is what gets marked read', () => {
    const list = [
      msg('c1', '3', { senderId: ME }),
      msg('b1', '2', { senderId: THEM }),
      msg('a1', '1', { senderId: THEM }),
      msg('d1', '0', { senderId: null, kind: 'system' }),
    ];
    expect(newestUnreadFromOther(list, ME)?.body).toBe('b1');
    expect(newestUnreadFromOther([list[0]!], ME)).toBeUndefined();
  });

  it('pending messages settle once the API has them', () => {
    const p = [
      { clientId: 'x', key: 'k', body: 'hi', createdAt: 't', status: 'sending' as const },
      { clientId: 'y', key: 'k2', body: 'yo', createdAt: 't', status: 'failed' as const },
    ];
    expect(settlePending(p, new Set(['x'])).map((q) => q.clientId)).toEqual(['y']);
  });
});

describe('sending problems', () => {
  it.each([
    [403, { code: 'verification.required' }, { kind: 'verify' }],
    [
      403,
      { code: 'verification.other_party_pending' },
      { kind: 'reload', message: 'chat.blocker.otherPending' },
    ],
    [409, { code: 'match.closed' }, { kind: 'reload', message: 'chat.blocker.closed' }],
    [404, {}, { kind: 'reload', message: 'chat.errors.gone' }],
    [
      429,
      { code: 'message.new_conversation_limit' },
      { kind: 'failed', message: 'chat.errors.newChatLimit' },
    ],
    [429, { code: 'rate_limited' }, { kind: 'failed', message: 'chat.errors.tooFast' }],
    [422, { code: 'validation.failed' }, { kind: 'failed', message: 'chat.errors.invalid' }],
    ['network', undefined, { kind: 'failed', message: 'chat.errors.network' }],
    [500, {}, { kind: 'failed', message: 'chat.errors.generic' }],
  ] as const)('%s %j', (status, body, problem) => {
    expect(sendProblem(status, body)).toEqual(problem);
  });

  it('blockers name their banner', () => {
    expect(blockerNotice('verification.required')).toBe('chat.blocker.verify');
    expect(blockerNotice(null)).toBeNull();
  });
});

describe('the Rishtas list', () => {
  const summary = (id: string, last: MatchSummary['lastMessage']): MatchSummary => ({
    id,
    kind: 'person',
    status: 'matched',
    other: { id: THEM, displayName: 'Meera', photoUrl: null, verified: true },
    listing: null,
    lastMessage: last,
    unreadCount: 0,
    chatBlocker: null,
    createdAt: 't',
    lastMessageAt: null,
  });
  const last = (over: Partial<NonNullable<MatchSummary['lastMessage']>> = {}) => ({
    senderId: ME,
    kind: 'text' as const,
    body: 'hello',
    deleted: false,
    warning: false,
    createdAt: 't',
    ...over,
  });

  it('new Rishtas (nobody wrote yet) apart from chats', () => {
    const s = rishtaSections([summary('a', null), summary('b', last())]);
    expect(s.fresh.map((m) => m.id)).toEqual(['a']);
    expect(s.chats.map((m) => m.id)).toEqual(['b']);
  });

  it('previews say who wrote what', () => {
    expect(previewOf(summary('a', null), ME)).toEqual({
      key: 'rishtas.sayHi',
      params: { name: 'Meera' },
    });
    expect(previewOf(summary('b', last()), ME)).toEqual({ text: 'hello', mine: true });
    expect(previewOf(summary('c', last({ deleted: true, body: null })), ME)).toEqual({
      key: 'chat.deleted',
    });
    expect(
      previewOf(summary('d', last({ kind: 'system', body: null, senderId: null })), ME),
    ).toEqual({
      key: 'rishtas.update',
    });
    // A photo (FR-CHAT-02) says so; its link is never in the list.
    expect(previewOf(summary('e', last({ kind: 'image', body: null })), ME)).toEqual({
      key: 'chat.photo.preview',
    });
  });
});

describe('a chat photo processed in the background (docs/05 §8.9)', () => {
  it('says why it did not become a message', () => {
    expect(queuedPhotoProblem('explicit_content')).toEqual({
      kind: 'failed',
      message: 'chat.photo.refused',
    });
    expect(queuedPhotoProblem('not_allowed')).toEqual({
      kind: 'reload',
      message: 'chat.blocker.closed',
    });
    for (const e of ['unsupported_format', 'not_an_image', 'animated', 'too_large'])
      expect(queuedPhotoProblem(e)).toEqual({ kind: 'failed', message: 'chat.errors.invalid' });
    for (const e of ['timeout', 'processing_failed', 'upload_missing', null] as const)
      expect(queuedPhotoProblem(e)).toEqual({ kind: 'failed', message: 'chat.errors.generic' });
  });
});
