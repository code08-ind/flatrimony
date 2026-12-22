/**
 * The selfie liveness check with AWS Rekognition Face Liveness (LIVENESS_PROVIDER=aws; T16.3):
 *  1. start: CreateFaceLivenessSession
 *     (https://docs.aws.amazon.com/rekognition/latest/APIReference/API_CreateFaceLivenessSession.html)
 *     returns a SessionId. The member is sent to the website's /{locale}/liveness/{SessionId}, which
 *     runs the Amplify FaceLivenessDetector (the session id is the only thing in the URL). Audit
 *     images are switched off (AuditImagesLimit 0) and nothing goes to S3.
 *  2. the page says it is done (POST /v1/liveness/complete): Rekognition sends no webhook.
 *  3. result: GetFaceLivenessSessionResults
 *     (https://docs.aws.amazon.com/rekognition/latest/APIReference/API_GetFaceLivenessSessionResults.html):
 *     Status CREATED/IN_PROGRESS = still pending; SUCCEEDED has a Confidence 0-100 and a reference
 *     image (bytes, up to 64 KB). Live = Confidence at or above LIVENESS_MIN_CONFIDENCE.
 *  4. face match: CompareFaces (https://docs.aws.amazon.com/rekognition/latest/APIReference/API_CompareFaces.html)
 *     of the reference image with the member's approved profile photos (first match wins) at
 *     FACE_MATCH_MIN_SIMILARITY. No face data or image is stored or logged here.
 * Errors carry only the AWS error name. A session AWS no longer knows has expired: failed.
 */
import {
  CompareFacesCommand,
  CreateFaceLivenessSessionCommand,
  GetFaceLivenessSessionResultsCommand,
} from '@aws-sdk/client-rekognition';
import sharp from 'sharp';
import {
  awsErrorName,
  REKOGNITION_TIMEOUT_MS,
  type RekognitionLike,
} from '../../lib/aws-rekognition.js';
import { LivenessUnavailable, type LivenessProvider, type LivenessResult } from './selfie.js';

export const AWS_LIVENESS_NAME = 'aws_rekognition_liveness';
/**
 * When the attempt expires. AWS drops a session, with its result, 3 minutes after making it; the
 * extra half minute lets a check finished at the very end still be decided.
 */
export const AWS_LIVENESS_TTL_MS = 3.5 * 60_000;
/** At most this many profile photos are compared (the first that matches wins). */
const MAX_PHOTOS = 3;

export interface AwsLivenessOptions {
  client: RekognitionLike;
  /** The website's origin (WEB_APP_URL): the check page lives there. */
  webAppUrl: string;
  /** The profile photos of the member whose attempt this is (WebP bytes), first photo first. */
  loadPhotos: (providerRef: string) => Promise<Buffer[]>;
  minConfidence: number;
  minSimilarity: number;
  ttlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

const unavailable = (err: unknown) => new LivenessUnavailable(awsErrorName(err));

export function awsLivenessProvider(opts: AwsLivenessOptions): LivenessProvider {
  const timeoutMs = opts.timeoutMs ?? REKOGNITION_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const ttlMs = opts.ttlMs ?? AWS_LIVENESS_TTL_MS;
  const base = opts.webAppUrl.replace(/\/+$/, '');
  const send = (command: unknown) =>
    opts.client.send(command, { abortSignal: AbortSignal.timeout(timeoutMs) });

  return {
    name: AWS_LIVENESS_NAME,
    clientCompletes: true,
    async start({ verificationId, locale = 'en' }) {
      let out;
      try {
        out = (await send(
          new CreateFaceLivenessSessionCommand({
            // Retried calls for the same attempt return the same session.
            ClientRequestToken: verificationId,
            Settings: { AuditImagesLimit: 0 },
          }),
        )) as { SessionId?: string };
      } catch (err) {
        throw unavailable(err);
      }
      if (!out.SessionId) throw new LivenessUnavailable('NoSessionId');
      return {
        providerRef: out.SessionId,
        redirectUrl: `${base}/${locale}/liveness/${encodeURIComponent(out.SessionId)}`,
        expiresAt: new Date(now() + ttlMs),
      };
    },

    async result(providerRef): Promise<LivenessResult | null> {
      let out: {
        Status?: string;
        Confidence?: number;
        ReferenceImage?: { Bytes?: Uint8Array };
      };
      try {
        out = (await send(
          new GetFaceLivenessSessionResultsCommand({ SessionId: providerRef }),
        )) as typeof out;
      } catch (err) {
        // Gone after its 3 minutes: decided now, so the member can start again at once.
        if (awsErrorName(err) === 'SessionNotFoundException')
          return { state: 'failed', reason: 'provider_error' };
        throw unavailable(err);
      }
      if (out.Status === 'CREATED' || out.Status === 'IN_PROGRESS') return { state: 'pending' };
      if (out.Status !== 'SUCCEEDED') return { state: 'failed', reason: 'provider_error' };
      if ((out.Confidence ?? 0) < opts.minConfidence)
        return { state: 'done', live: false, matchesPhotos: false };
      const reference = out.ReferenceImage?.Bytes;
      if (!reference?.length) return { state: 'failed', reason: 'provider_error' };

      const photos = (await opts.loadPhotos(providerRef)).slice(0, MAX_PHOTOS);
      for (const photo of photos) {
        let target: Buffer;
        try {
          target = await sharp(photo).jpeg({ quality: 90 }).toBuffer();
        } catch {
          continue; // an unreadable stored photo cannot match; the next may
        }
        try {
          const cmp = (await send(
            new CompareFacesCommand({
              SourceImage: { Bytes: reference },
              TargetImage: { Bytes: target },
              SimilarityThreshold: opts.minSimilarity,
            }),
          )) as { FaceMatches?: { Similarity?: number }[] };
          if ((cmp.FaceMatches ?? []).some((m) => (m.Similarity ?? 0) >= opts.minSimilarity))
            return { state: 'done', live: true, matchesPhotos: true };
        } catch (err) {
          // "No face in the image" is a refusal of that photo, not an outage.
          if (awsErrorName(err) === 'InvalidParameterException') continue;
          throw unavailable(err);
        }
      }
      return { state: 'done', live: true, matchesPhotos: false };
    },
  };
}
