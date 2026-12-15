/**
 * The card is drawn as in production, where only the JPEG and WebP decoders may run
 * (restrictImageDecoders, lib/image.ts): nothing else in it may need decoding. Its own file, so
 * the restriction (global to sharp in this process) does not reach other tests.
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { biodataCardContent, renderBiodataCard } from '../src/lib/biodata-card.js';
import { restrictImageDecoders } from '../src/lib/image.js';

describe('Flat Biodata card with the production decoders only', () => {
  it('draws the card, with a WebP photo as stored', async () => {
    const photo = await sharp({
      create: { width: 500, height: 400, channels: 3, background: '#336699' },
    })
      .webp()
      .toBuffer();
    restrictImageDecoders();
    const content = biodataCardContent(
      {
        displayName: 'Ravi',
        age: 24,
        intent: 'pair_up',
        category: 'student',
        badges: [{ type: 'identity_verified' }],
        preferences: {
          budgetMinInr: 9000,
          budgetMaxInr: 12000,
          moveInFrom: '2027-02-01',
          areaIds: [],
        },
        lifestyle: { food: 'veg', smoking: 'no' },
      } as never,
      ['Sector 62'],
      'hi',
    );
    for (const p of [photo, null]) {
      const png = await renderBiodataCard(content, 'hi', p);
      // The output is checked from its header: reading it back would need the PNG decoder.
      expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(png.readUInt32BE(16)).toBe(1080);
      expect(png.readUInt32BE(20)).toBe(1350);
    }
  }, 30_000);
});
