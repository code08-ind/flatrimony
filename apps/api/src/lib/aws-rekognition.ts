/**
 * The one AWS Rekognition client the API uses (photo moderation, selfie liveness and face match).
 * Region from AWS_REGION (default ap-south-1: Mumbai has image analysis and Face Liveness, see
 * https://docs.aws.amazon.com/general/latest/gr/rekognition.html); credentials from
 * AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY when set, else the SDK's default provider chain.
 * Nothing sent to AWS or returned by it is logged here.
 */
import { RekognitionClient } from '@aws-sdk/client-rekognition';

/** The part of the SDK client the API uses, so tests can stand in without the network. */
export interface RekognitionLike {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

/** Each call gives up after this long (the callers retry or answer "try again"). */
export const REKOGNITION_TIMEOUT_MS = 10_000;

export function createRekognitionClient(opts: {
  region: string;
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
}): RekognitionLike {
  return new RekognitionClient({
    region: opts.region,
    maxAttempts: 2,
    ...(opts.accessKeyId && opts.secretAccessKey
      ? { credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey } }
      : {}),
  }) as unknown as RekognitionLike;
}

/** Only the error's name travels (never the message: it can echo request data). */
export function awsErrorName(err: unknown): string {
  return err instanceof Error ? err.name : 'Error';
}
