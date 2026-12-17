import { describe, expect, it } from 'vitest';
import {
  judgePhoto,
  MOCK_EXPLICIT_SIZE,
  MOCK_NO_FACE_SIZE,
  mockImageModerator,
} from '../src/lib/image-moderation.js';
import { loadEnv } from '../src/env.js';

const image = (width: number, height: number) => ({ webp: Buffer.alloc(0), width, height });

describe('the automatic photo check (FR-BIO-07)', () => {
  it('without a vendor nothing is checked: the face stays unknown', async () => {
    expect(await judgePhoto(null, image(800, 600))).toEqual({ refused: false, hasFace: null });
  });

  it('the mock decides by size, so tests can ask for each answer', async () => {
    const mock = mockImageModerator();
    expect(await judgePhoto(mock, image(800, 600))).toEqual({ refused: false, hasFace: true });
    expect(await judgePhoto(mock, image(MOCK_NO_FACE_SIZE, MOCK_NO_FACE_SIZE))).toEqual({
      refused: false,
      hasFace: false,
    });
    expect(await judgePhoto(mock, image(MOCK_EXPLICIT_SIZE, MOCK_EXPLICIT_SIZE))).toEqual({
      refused: true,
    });
  });

  it('no check is the default', () => {
    expect(loadEnv({ NODE_ENV: 'test' }).IMAGE_MODERATION_PROVIDER).toBe('none');
  });
});
