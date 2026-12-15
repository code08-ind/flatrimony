import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  biodataCardContent,
  CARD_HEIGHT,
  CARD_WIDTH,
  renderBiodataCard,
} from '../src/lib/biodata-card.js';

const asha = {
  displayName: 'Asha',
  age: 26,
  hideAge: false,
  intent: 'need_room',
  category: 'professional',
  badges: [{ type: 'identity_verified' }, { type: 'work_verified' }],
  preferences: {
    budgetMinInr: 15000,
    budgetMaxInr: 22000,
    moveInFrom: '2027-01-05',
    moveInTo: '2027-01-31',
    leaseMonths: 11,
    flatmateGenderPref: 'any',
    areaIds: [1, 2],
  },
  lifestyle: {
    bedtime: '23:00',
    wakeTime: '07:00',
    cleaning: 'daily',
    smoking: 'no',
    pets: 'love',
    food: 'veg',
  },
} as never;

describe('Flat Biodata card (FR-BIO-10)', () => {
  it('says what other members see, and nothing more', () => {
    const c = biodataCardContent(asha, ['Cyber City', 'Sector 29'], 'en');
    expect(c.heading).toBe('Asha, 26');
    expect(c.badges).toEqual(['Verified with DigiLocker', 'Verified company']);
    expect(Object.fromEntries(c.rows.map((r) => [r.label, r.value]))).toEqual({
      'Looking for': 'I need a room',
      'About me': 'Working professional',
      Budget: '₹15,000 to ₹22,000 a month',
      'Moving in': 'From 5 Jan 2027',
      Areas: 'Cyber City, Sector 29',
      Habits: 'Food: Veg · Smoking: No · Cleaning: Daily · Pets: Love them',
    });
    // A member's other data never reaches the card: number, date of birth, exact place.
    const withMore = {
      ...(asha as object),
      phone: '+919876543210',
      dateOfBirth: '2000-04-17',
      anchor: { location: { lat: 28.4951, lng: 77.0891 }, label: 'Tower B, DLF Cyber City' },
    } as never;
    const all = JSON.stringify(biodataCardContent(withMore, ['Cyber City'], 'en'));
    for (const secret of ['9876543210', '2000-04-17', '17 Apr', '28.49', '77.08', 'Tower B'])
      expect(all).not.toContain(secret);
  });

  it('leaves the age out when the member hides it (FR-PRIV-04), and speaks Hindi', () => {
    const hidden = biodataCardContent({ ...(asha as object), hideAge: true } as never, [], 'hi');
    expect(hidden.heading).toBe('Asha');
    expect(hidden.title).toBe('फ़्लैट बायोडाटा');
    expect(hidden.rows.map((r) => r.label)).not.toContain('इलाके'); // no areas given
  });

  it('draws a 1080 × 1350 PNG, with or without a photo', async () => {
    const content = biodataCardContent(asha, ['Cyber City'], 'en');
    const photo = await sharp({
      create: { width: 400, height: 300, channels: 3, background: '#996633' },
    })
      .jpeg()
      .toBuffer();
    for (const p of [null, photo]) {
      const meta = await sharp(await renderBiodataCard(content, 'en', p)).metadata();
      expect(meta).toMatchObject({ format: 'png', width: CARD_WIDTH, height: CARD_HEIGHT });
    }
  }, 30_000);
});
