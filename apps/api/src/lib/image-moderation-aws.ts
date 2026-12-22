/**
 * The automatic photo check with AWS Rekognition (IMAGE_MODERATION_PROVIDER=aws; FR-BIO-07):
 *   * DetectModerationLabels (https://docs.aws.amazon.com/rekognition/latest/APIReference/API_DetectModerationLabels.html):
 *     the photo is explicit when a label of the top-level category "Explicit" (nudity, sexual
 *     activity, sex toys; v7 taxonomy) or the older "Explicit Nudity" family is found with at least
 *     EXPLICIT_MIN_CONFIDENCE. Swimwear, kissing and non-explicit nudity are not refused: a moderator
 *     sees reported photos. (The label names are from the Rekognition moderation label list; the
 *     exact list could not be re-checked online, so the match is by name and parent name.)
 *   * DetectFaces (https://docs.aws.amazon.com/rekognition/latest/APIReference/API_DetectFaces.html):
 *     a face is visible when one is found with at least FACE_MIN_CONFIDENCE.
 * The photo goes as bytes (never through S3). Rekognition takes JPEG or PNG only, so the re-encoded
 * WebP is converted to JPEG first. Errors carry only the error name: the photo job retries them.
 */
import sharp from 'sharp';
import { DetectFacesCommand, DetectModerationLabelsCommand } from '@aws-sdk/client-rekognition';
import type { ImageModerator } from './image-moderation.js';
import { ApiError } from '../plugins/errors.js';
import { awsErrorName, REKOGNITION_TIMEOUT_MS, type RekognitionLike } from './aws-rekognition.js';

/** Labels are requested from this confidence up; only EXPLICIT_MIN_CONFIDENCE ones refuse a photo. */
export const MODERATION_MIN_CONFIDENCE = 60;
/** A photo is refused as explicit at this confidence (0-100) or more. */
export const EXPLICIT_MIN_CONFIDENCE = 80;
/** A face counts at this confidence (0-100) or more. */
export const FACE_MIN_CONFIDENCE = 90;

const EXPLICIT_PARENTS = new Set(['Explicit', 'Explicit Nudity']);

interface ModerationLabel {
  Name?: string;
  ParentName?: string;
  Confidence?: number;
}

/**
 * The vendor could not be reached or refused the call. The photo job retries; a photo sent straight
 * to a route (a chat, the move-in log) answers "try again" (503), not a server error.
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

export function awsImageModerator(
  client: RekognitionLike,
  opts: { timeoutMs?: number } = {},
): ImageModerator {
  const timeoutMs = opts.timeoutMs ?? REKOGNITION_TIMEOUT_MS;
  return {
    name: 'aws_rekognition',
    async check({ webp }) {
      try {
        const bytes = await sharp(webp).jpeg({ quality: 90 }).toBuffer();
        const abortSignal = AbortSignal.timeout(timeoutMs);
        const [moderation, faces] = (await Promise.all([
          client.send(
            new DetectModerationLabelsCommand({
              Image: { Bytes: bytes },
              MinConfidence: MODERATION_MIN_CONFIDENCE,
            }),
            { abortSignal },
          ),
          client.send(new DetectFacesCommand({ Image: { Bytes: bytes } }), { abortSignal }),
        ])) as [
          { ModerationLabels?: ModerationLabel[] },
          { FaceDetails?: { Confidence?: number }[] },
        ];
        const explicit = (moderation.ModerationLabels ?? []).some(
          (l) =>
            (l.Confidence ?? 0) >= EXPLICIT_MIN_CONFIDENCE &&
            (EXPLICIT_PARENTS.has(l.Name ?? '') || EXPLICIT_PARENTS.has(l.ParentName ?? '')),
        );
        const hasFace = (faces.FaceDetails ?? []).some(
          (f) => (f.Confidence ?? 0) >= FACE_MIN_CONFIDENCE,
        );
        return { explicit, hasFace };
      } catch (err) {
        throw new ImageModerationUnavailable(awsErrorName(err));
      }
    },
  };
}
