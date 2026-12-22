import { describe, expect, it } from 'vitest';
import { t as format, type MessageKey } from '@flatrimony/i18n';
import type { MoveInLog } from '@flatrimony/shared';
import { escapeHtml, moveInLogHtml } from '../src/stay/moveInHtml';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const hash = 'a'.repeat(64);
const log: MoveInLog = {
  id: id(1),
  stayId: id(2),
  lockedAt: '2026-12-12T10:00:00.000Z',
  contentHash: 'b'.repeat(64),
  items: [
    {
      id: id(3),
      roomLabel: 'Kitchen <script>',
      note: 'Crack in the "left" tile',
      url: 'https://storage.test/sign/x',
      sha256: hash,
      takenAt: '2026-12-10T09:30:00.000Z',
      location: { lat: 28.495123, lng: 77.089456 },
      addedBy: id(4),
      createdAt: '2026-12-10T09:31:00.000Z',
    },
  ],
  signatures: [{ userId: id(4), displayName: 'Asha', signedAt: '2026-12-12T10:00:00.000Z' }],
  waitingFor: [],
};
const stay = {
  startedOn: '2026-12-01',
  members: [
    {
      userId: id(4),
      displayName: 'Asha',
      joinedOn: '2026-12-01',
      leftOn: null,
      leavingOn: null,
      removal: null,
      confirmed: true,
    },
    {
      userId: id(5),
      displayName: 'Meera',
      joinedOn: '2026-12-01',
      leftOn: null,
      leavingOn: null,
      removal: null,
      confirmed: true,
    },
  ],
};
const render = (locale: 'en' | 'hi', l: MoveInLog = log) =>
  moveInLogHtml(l, stay, {
    t: (k, v) => format(locale, k as MessageKey, v),
    locale,
    photos: { [id(3)]: 'data:image/webp;base64,AAAA' },
    generatedAt: '2026-12-12T11:00:00.000Z',
  });

describe('move-in log PDF page (FR-MOVE-04)', () => {
  it('escapes what members wrote', () => {
    expect(escapeHtml('<a href="x">\'&')).toBe('&#60;a href=&#34;x&#34;&#62;&#39;&#38;');
    const html = render('en');
    expect(html).not.toContain('<script>');
    expect(html).toContain('Kitchen &#60;script&#62;');
    expect(html).toContain('Crack in the &#34;left&#34; tile');
  });

  it('carries the evidence: the fingerprint, each photo (embedded) and its hash, signatures', () => {
    const html = render('en');
    expect(html).toContain('b'.repeat(64));
    expect(html).toContain(`SHA-256: ${hash}`);
    expect(html).toContain('src="data:image/webp;base64,AAAA"');
    expect(html).toContain('Asha, Meera');
    expect(html).toContain('Place 28.4951, 77.0895');
    expect(html).toContain('Signed by everyone and locked');
  });

  it('says plainly when it is still a draft', () => {
    const html = render('en', { ...log, lockedAt: null, contentHash: null, signatures: [] });
    expect(html).toContain('Not locked yet');
    expect(html).toContain('Nobody has signed yet.');
  });

  it('in Hindi, marked as Hindi for shaping', () => {
    const html = render('hi');
    expect(html).toContain('<html lang="hi">');
    expect(html).toContain('हस्ताक्षर');
  });
});
