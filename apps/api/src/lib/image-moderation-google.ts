/**
 * The automatic photo check with Google Cloud Vision (IMAGE_MODERATION_PROVIDER=google; FR-BIO-07):
 * one images:annotate call per photo
 * (https://docs.cloud.google.com/vision/docs/reference/rest/v1/images/annotate) with two features:
 *   * SAFE_SEARCH_DETECTION: the photo is explicit when `adult` (nudity, sexual content) is LIKELY
 *     or VERY_LIKELY. `racy` (swimwear, revealing clothes) is not refused: a moderator sees reports.
 *   * FACE_DETECTION: a face is visible when one is found with at least FACE_MIN_CONFIDENCE.
 * The re-encoded WebP goes in the request itself (never through a bucket); Google keeps it in memory
 * only (https://docs.cloud.google.com/vision/docs/data-usage). Signing in is @flatrimony/google-api
 * with the runtime's own service account (Cloud Run), so there is no key to store. A photo without a
 * clear answer is never let through: the photo job retries it. Errors carry only a status or a name.
 */
import { googleApi } from '@flatrimony/google-api';
import { ApiError } from '../plugins/errors.js';
import type { ImageModerator } from './image-moderation.js';

const ANNOTATE = 'https://vision.googleapis.com/v1/images:annotate';
const SCOPE = 'https://www.googleapis.com/auth/cloud-vision';
const TIMEOUT_MS = 10_000;
/** A face counts at this detection confidence (0-1) or more. */
export const FACE_MIN_CONFIDENCE = 0.8;

const EXPLICIT = new Set(['LIKELY', 'VERY_LIKELY']);
const NOT_EXPLICIT = new Set(['VERY_UNLIKELY', 'UNLIKELY', 'POSSIBLE']);

/**
 * The vendor could not be reached or gave no answer. The photo job retries; a photo sent straight to
 * a route (a chat, the move-in log) answers "try again" (503), not a server error.
 */
export class ImageModerationUnavailable extends ApiError {
  constructor(code: string) {
    super('upstream.unavailable', {
      title: 'Photos cannot be checked right now',
      detail: 'Send the photo again in a moment.',
    });
    this.message = `image moderation unavailable: ${code}`;
    this.name = 'ImageModerationUnavailable';
  }
}

interface AnnotateResponse {
  responses?: {
    safeSearchAnnotation?: { adult?: string };
    faceAnnotations?: { detectionConfidence?: number }[];
    /** Set when a feature failed; the annotations that are present are still right. */
    error?: { code?: number };
  }[];
}

export function googleImageModerator(
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; now?: (() => number) | undefined } = {},
): ImageModerator {
  const google = googleApi({
    scope: SCOPE,
    unavailable: (message) => new ImageModerationUnavailable(message),
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs ?? TIMEOUT_MS,
    now: opts.now,
  });
  return {
    name: 'google_vision',
    async check({ webp }) {
      const res = await google(ANNOTATE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requests: [
            {
              image: { content: webp.toString('base64') },
              features: [
                { type: 'SAFE_SEARCH_DETECTION' },
                { type: 'FACE_DETECTION', maxResults: 5 },
              ],
            },
          ],
        }),
      });
      if (!res.ok) throw new ImageModerationUnavailable(`google answered ${res.status}`);
      const body = (await res.json().catch(() => null)) as AnnotateResponse | null;
      const answer = body?.responses?.[0];
      const adult = answer?.safeSearchAnnotation?.adult ?? '';
      // Explicit is explicit, even when the other feature failed.
      if (EXPLICIT.has(adult)) return { explicit: true, hasFace: false };
      if (answer?.error)
        throw new ImageModerationUnavailable(
          `google image error ${answer.error.code ?? 'unknown'}`,
        );
      if (!NOT_EXPLICIT.has(adult))
        throw new ImageModerationUnavailable('google answered without a verdict');
      const hasFace = (answer?.faceAnnotations ?? []).some(
        (f) => (f.detectionConfidence ?? 0) >= FACE_MIN_CONFIDENCE,
      );
      return { explicit: false, hasFace };
    },
  };
}
