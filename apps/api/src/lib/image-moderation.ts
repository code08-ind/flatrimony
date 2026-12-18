/**
 * The automatic photo check (FR-BIO-07; docs/05 §8.3): is there a face, and is the photo explicit.
 * Every member photo passes it once re-encoded (profile, listing, chat and move-in photos):
 *   * explicit: the photo is refused (`explicit_content`), never stored or shown;
 *   * a profile photo with a face (or any photo after the first) is approved at once; a first photo
 *     without a face waits for a moderator, as every photo did before.
 *
 * A real image-moderation vendor (AWS Rekognition, Google Vision SafeSearch, Azure Content Safety,
 * Hive, Sightengine…) is **Blocked** on the founder's choice and account. Until then:
 *   * `none` (the default, and production's only choice): no check. `hasFace` stays unknown and
 *     every profile photo waits for a moderator.
 *   * `mock` (refused in production): a stand-in for tests that decides by the photo's size, so a
 *     test can ask for either answer: 333×333 pixels is explicit, 444×444 has no face, anything else
 *     has a face and is fine.
 * Results carry no image data and are never logged with personal data.
 */

export interface ImageVerdict {
  /** A face is visible (FR-BIO-07: the first profile photo must show one). */
  hasFace: boolean;
  /** Nudity or sexual content (community rules: no dating or sexual content). */
  explicit: boolean;
}

export interface ImageModerator {
  /** Stored in logs only (never with the image). */
  name: string;
  /** The verdict on a re-encoded photo; throws when the vendor cannot be reached (retried). */
  check(image: { webp: Buffer; width: number; height: number }): Promise<ImageVerdict>;
}

export const MOCK_EXPLICIT_SIZE = 333;
export const MOCK_NO_FACE_SIZE = 444;

export function mockImageModerator(): ImageModerator {
  return {
    name: 'mock',
    async check({ width, height }) {
      const square = (n: number) => width === n && height === n;
      return { explicit: square(MOCK_EXPLICIT_SIZE), hasFace: !square(MOCK_NO_FACE_SIZE) };
    },
  };
}

/** What a photo's check means for storing it. `null` moderator: no check (the default). */
export async function judgePhoto(
  moderator: ImageModerator | null,
  image: { webp: Buffer; width: number; height: number },
): Promise<{ refused: true } | { refused: false; hasFace: boolean | null }> {
  if (!moderator) return { refused: false, hasFace: null };
  const verdict = await moderator.check(image);
  return verdict.explicit ? { refused: true } : { refused: false, hasFace: verdict.hasFace };
}
