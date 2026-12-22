/**
 * Runtime configuration, validated at startup (docs/03 §5.1 rule 3): the process exits if a
 * required value is missing. Vendor secrets are optional until the matching module ships;
 * none are ever committed (see .env.example).
 */
import { z } from 'zod';
import { smsSettingsProblem } from '@flatrimony/texting';
import { parseFieldKey } from '@flatrimony/field-crypto';
import { parseWebhookSecrets } from './lib/standard-webhooks.js';

const csv = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
  );

/** A bare browser origin (`https://app.example.com`, no path or trailing slash): what CORS compares. */
const isBareOrigin = (value: string) => {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
};
const isLocalOrigin = (origin: string) => {
  const host = new URL(origin).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
};

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('development'),
  APP_ENV: z.enum(['local', 'staging', 'production']).default('local'),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /**
   * Error reports (docs/runbooks/monitoring.md). Not a secret: it only lets a client send events. Empty or
   * unset: nothing is sent.
   */
  SENTRY_DSN: z
    .string()
    .trim()
    .transform((v) => v || undefined)
    .pipe(z.url().optional())
    .optional(),
  /** Set by Cloud Run: the running revision, the release name in error reports. */
  K_REVISION: z.string().optional(),
  DATABASE_URL: z.string().url().optional(),
  SUPABASE_URL: z.string().url().optional(),
  /** Server-only key for Storage (profile photos, T2.10). Secret Manager outside local; never in clients. */
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20).optional(),
  SUPABASE_JWT_ISSUER: z.string().url().optional(),
  SUPABASE_JWKS_URL: z.string().url().optional(),
  SUPABASE_JWT_SECRET: z.string().min(32).optional(),
  /** Standard Webhooks secret(s) for the Supabase Auth Send SMS hook: `v1,whsec_<base64>`. */
  SEND_SMS_HOOK_SECRETS: z
    .string()
    .optional()
    .superRefine((v, ctx) => {
      if (v === undefined) return;
      try {
        parseWebhookSecrets(v);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: (err as Error).message });
      }
    }),
  /** AES-256-GCM key for encrypted fields (verified names; docs/04 §13): `v1:<base64 of 32 bytes>`. */
  FIELD_ENCRYPTION_KEY: z
    .string()
    .optional()
    .superRefine((v, ctx) => {
      if (v === undefined) return;
      try {
        parseFieldKey(v);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: (err as Error).message });
      }
    }),
  /**
   * DigiLocker identity provider (T3.1, T16.2): `mock` (default; refused in production) or
   * `messagecentral` (Message Central eKYCNow; needs MESSAGE_CENTRAL_EKYC_API_KEY and
   * MESSAGE_CENTRAL_EKYC_CUSTOMER_ID).
   */
  DIGILOCKER_PROVIDER: z.enum(['mock', 'messagecentral']).default('mock'),
  /** eKYCNow API key (console → Developers Guide → API Key), without the "Bearer " prefix. */
  MESSAGE_CENTRAL_EKYC_API_KEY: z.string().min(1).optional(),
  /** eKYCNow Customer ID (console → Settings). */
  MESSAGE_CENTRAL_EKYC_CUSTOMER_ID: z.string().min(1).optional(),
  /**
   * Payments (v1.1, FR-PAY). `razorpay` (T16.7: the website; needs RAZORPAY_KEY_ID,
   * RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET) or `mock`, which production refuses.
   */
  PAYMENTS_PROVIDER: z.enum(['none', 'mock', 'razorpay']).default('mock'),
  /** Razorpay's public key id (sent to Checkout) and its secret (orders, refunds, signatures). */
  RAZORPAY_KEY_ID: z.string().min(1).optional(),
  RAZORPAY_KEY_SECRET: z.string().min(1).optional(),
  /**
   * The video provider for live video tours in chat (FR-SAFE-06): `hms` (100ms, T16.4; needs the
   * HMS_* settings) or `mock` (refused in production). Unset: `mock` in local development,
   * `none` elsewhere (no tours offered).
   */
  VIDEO_PROVIDER: z.enum(['none', 'mock', 'hms']).optional(),
  /** 100ms app access key and secret (dashboard > Developer; they sign the management token). */
  HMS_ACCESS_KEY: z.string().min(1).optional(),
  HMS_APP_SECRET: z.string().min(1).optional(),
  /** The 100ms template for tour rooms: no recording, one role for the two members. */
  HMS_TEMPLATE_ID: z.string().min(1).optional(),
  /** The Prebuilt subdomain: `<HMS_SUBDOMAIN>.app.100ms.live`. */
  HMS_SUBDOMAIN: z
    .string()
    .regex(/^[A-Za-z0-9-]+$/, 'letters, digits and hyphens only')
    .optional(),
  /** The template role the two members join as (default `guest`). */
  HMS_ROLE: z.string().min(1).optional(),
  /**
   * The selfie liveness provider (FR-VER-04). Only `mock` exists until the founder picks a vendor
   * (Blocked); refused in production, where the selfie check is then not offered. Unset: `mock`
   * in local development, `none` elsewhere.
   */
  LIVENESS_PROVIDER: z.enum(['none', 'mock', 'aws']).optional(),
  /** Liveness confidence (0-100) at or above which a selfie counts as a live person (aws). */
  LIVENESS_MIN_CONFIDENCE: z.coerce.number().min(0).max(100).default(80),
  /** CompareFaces similarity (0-100) at or above which the selfie matches a profile photo (aws). */
  FACE_MATCH_MIN_SIMILARITY: z.coerce.number().min(0).max(100).default(90),
  /** Standard Webhooks secret(s) the liveness provider signs its webhooks with. */
  LIVENESS_WEBHOOK_SECRETS: z
    .string()
    .optional()
    .superRefine((v, ctx) => {
      if (v === undefined) return;
      try {
        parseWebhookSecrets(v);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: (err as Error).message });
      }
    }),
  /**
   * The automatic photo check (FR-BIO-07: a face, no explicit content). `none` until the founder
   * picks an image-moderation vendor (Blocked): every first profile photo waits for a moderator.
   * `mock` is a size-based stand-in for tests (lib/image-moderation.ts), refused in production.
   */
  /**
   * Google Play Billing for Move Pass and boosts bought in the Android app (T16.8). `none`: not
   * on sale in the app. `mock` lets local development and CI buy without Google; its tokens can be
   * made up by anyone, so it is refused outside local. Unset: `mock` in local, `none` elsewhere
   * (the website can open before the Play Console account exists). `google` verifies each
   * purchase token with the Google Play Developer API and needs GOOGLE_PLAY_PACKAGE_NAME. Without
   * GOOGLE_PLAY_SERVICE_ACCOUNT_JSON it uses the runtime's service account (Cloud Run).
   */
  PLAY_BILLING_PROVIDER: z.enum(['none', 'mock', 'google']).optional(),
  GOOGLE_PLAY_PACKAGE_NAME: z.string().min(1).optional(),
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: z
    .string()
    .optional()
    .superRefine((v, ctx) => {
      if (v === undefined) return;
      try {
        const j = JSON.parse(v) as { client_email?: unknown; private_key?: unknown };
        if (typeof j.client_email !== 'string' || typeof j.private_key !== 'string')
          throw new Error('missing client_email or private_key');
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: 'must be a service account key JSON with client_email and private_key',
        });
      }
    }),
  /** The Play Console product ids for our products (Play shows its own localised price). */
  PLAY_SKU_MOVE_PASS_30D: z.string().min(1).default('move_pass_30d'),
  PLAY_SKU_LISTING_BOOST_7D: z.string().min(1).default('listing_boost_7d'),
  IMAGE_MODERATION_PROVIDER: z.enum(['none', 'mock', 'aws']).default('none'),
  /**
   * AWS Rekognition (IMAGE_MODERATION_PROVIDER=aws, LIVENESS_PROVIDER=aws): the region (Face
   * Liveness and moderation are both available in ap-south-1) and, optionally, static keys; with
   * none the AWS default credential chain applies (instance or task role).
   */
  AWS_REGION: z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'an AWS region such as ap-south-1')
    .default('ap-south-1'),
  AWS_ACCESS_KEY_ID: z.string().min(1).optional(),
  AWS_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  /** The secret the payment provider signs webhooks with (Razorpay: HMAC-SHA256, hex). */
  RAZORPAY_WEBHOOK_SECRET: z.string().min(16).optional(),
  /** Standard Webhooks secret(s) the provider signs its webhooks with: `v1,whsec_<base64>`. */
  DIGILOCKER_WEBHOOK_SECRETS: z
    .string()
    .optional()
    .superRefine((v, ctx) => {
      if (v === undefined) return;
      try {
        parseWebhookSecrets(v);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: (err as Error).message });
      }
    }),
  /**
   * The API's public base URL, for links the API hands to clients (the mock DigiLocker consent
   * page). Required outside local; local default http://localhost:8080.
   */
  PUBLIC_API_URL: z.url().optional(),
  /**
   * Serve the mock DigiLocker consent page outside local development (staging testers). Anyone
   * can then verify as any identity, women-only included: only for environments with test data
   * and a single API instance (mock sessions live in memory). Default: only in local.
   */
  DIGILOCKER_MOCK_CONSENT_PAGE: z.enum(['true', 'false']).optional(),
  /** Pepper for HMAC lookup hashes of phones, devices, DigiLocker ids (docs/04 §13). Never rotate casually: bans and uniqueness depend on it. */
  HASH_PEPPER: z.string().min(32).optional(),
  /**
   * Sign-in codes and safety texts (T16.1). `mock` keeps them in memory (local, CI; refused in
   * production). `whatsapp` sends through Meta's WhatsApp Cloud API and falls back to Message
   * Central SMS when that is configured. `message_central` sends SMS only.
   */
  SMS_PROVIDER: z.enum(['mock', 'whatsapp', 'message_central']).default('mock'),
  /** WhatsApp Cloud API (SMS_PROVIDER=whatsapp). The token is a Secret Manager secret. */
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),
  /** Name of the approved AUTHENTICATION template (copy-code button). */
  WHATSAPP_OTP_TEMPLATE: z.string().min(1).optional(),
  /** Template language when the member's language has no translation of it (default en). */
  WHATSAPP_TEMPLATE_LANGUAGE: z.string().min(1).default('en'),
  /** Approved UTILITY templates for trusted-contact texts: body variables are {{1}} name, {{2}} link. */
  WHATSAPP_SAFETY_VISIT_TEMPLATE: z.string().min(1).optional(),
  WHATSAPP_SAFETY_SOS_TEMPLATE: z.string().min(1).optional(),
  /** Graph API version, for example v25.0. */
  WHATSAPP_API_VERSION: z.string().min(1).default('v25.0'),
  /** Message Central SMS (the fallback, or the only route with SMS_PROVIDER=message_central). */
  MESSAGE_CENTRAL_CUSTOMER_ID: z.string().min(1).optional(),
  /** The account password, already Base64-encoded as Message Central's token call wants it. */
  MESSAGE_CENTRAL_KEY: z.string().min(1).optional(),
  MESSAGE_CENTRAL_SENDER_ID: z.string().min(1).optional(),
  /** DLT template and entity ids; only when the text is not registered with Message Central. Both or neither. */
  MESSAGE_CENTRAL_TEMPLATE_ID: z.string().min(1).optional(),
  MESSAGE_CENTRAL_ENTITY_ID: z.string().min(1).optional(),
  /** The registered code text; `{otp}` is replaced by the code. */
  MESSAGE_CENTRAL_OTP_MESSAGE: z.string().min(1).optional(),
  /**
   * Proxies in front of the API whose X-Forwarded-For entries are trusted. Default 0: nothing is
   * trusted, so a client cannot pick its own IP (QA T2.3 D3). Cloud Run sets 1 (its front end;
   * infra/terraform). With Cloudflare in front (ADR-0007) use CF-Connecting-IP and restrict ingress
   * instead of raising this, or the run.app URL becomes spoofable.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /**
   * Local runs only (refused elsewhere): a higher per-IP request limit than RATE_LIMITS.globalPerIp
   * (300 a minute). The E2E suite makes every request from one address (CI's web-e2e-smoke).
   */
  LOCAL_IP_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).optional(),
  /**
   * Shared with the web app's server, which calls the API for signed-in web users (docs/05 §2):
   * requests carrying it are rate-limited by the client IP the web server forwards. Unset: the
   * forwarded IP is ignored and all web users share the web server's per-IP limit.
   */
  WEB_PROXY_SECRET: z.string().min(32).optional(),
  /** Origins whose browser pages may call the API (docs/05 §1). Empty: no cross-origin calls. */
  CORS_ALLOWED_ORIGINS: csv.refine((origins) => origins.every(isBareOrigin), {
    message: 'each entry must be a bare origin such as https://app.example.com',
  }),
  /**
   * The routing service (apps/routing, Valhalla) for commute zone previews. Without it previews are
   * the radius approximation (`approx: true`).
   */
  ROUTING_URL: z.url().optional(),
  /**
   * Place search for the office/college picker (T2.8). `mock` searches the seeded NCR areas (local
   * and CI); `google` needs GOOGLE_PLACES_API_KEY and is required in production.
   */
  PLACES_PROVIDER: z.enum(['mock', 'google']).default('mock'),
  GOOGLE_PLACES_API_KEY: z.string().min(1).optional(),
  /**
   * Walkthrough video storage (T3.6): Cloudflare R2's S3 API, or locally Supabase Storage's S3
   * endpoint (`supabase status`). Without it the video upload routes answer 503.
   */
  R2_ENDPOINT: z.url().optional(),
  R2_REGION: z.string().min(1).default('auto'),
  R2_ACCESS_KEY_ID: z.string().min(1).optional(),
  R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  R2_BUCKET: z.string().min(1).default('r2-walkthroughs'),
  /**
   * Play Integrity verification of walkthrough uploads (T3.6): `mock` (default; refused in
   * production) or `google`, which decodes tokens with Google's Play Integrity API. It needs
   * GOOGLE_PLAY_PACKAGE_NAME and signs in like Play Billing: GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, or
   * the runtime's service account (Cloud Run) without it.
   */
  PLAY_INTEGRITY_PROVIDER: z.enum(['mock', 'google']).default('mock'),
  /**
   * Transactional email for work/college email links (T3.3). `mock` (default) keeps messages in
   * memory and is refused in production; `resend` (T16.6) needs RESEND_API_KEY and EMAIL_FROM and a
   * verified sending domain (docs/runbooks/email-resend.md).
   */
  EMAIL_PROVIDER: z.enum(['mock', 'resend']).default('mock'),
  RESEND_API_KEY: z.string().min(1).optional(),
  /** Sender, e.g. `Flatrimony <no-reply@flatrimony.in>`. Its domain must be verified in Resend. */
  EMAIL_FROM: z.string().min(3).optional(),
  EMAIL_REPLY_TO: z.string().min(3).optional(),
  /**
   * The web app's public origin: email links open its confirm page (`/{locale}/verify-email`).
   * Required outside local; local default http://localhost:3000.
   */
  WEB_APP_URL: z
    .string()
    .optional()
    .refine((v) => v === undefined || isBareOrigin(v), {
      message: 'a bare origin such as https://flatrimony.in',
    }),
  APP_VERSION: z.string().default('0.0.0'),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  const env = parsed.data;
  if (
    env.APP_ENV === 'production' &&
    env.CORS_ALLOWED_ORIGINS.some((o) => o.startsWith('http:') || isLocalOrigin(o))
  ) {
    throw new Error('CORS_ALLOWED_ORIGINS must be https and not local in production');
  }
  if (env.PLACES_PROVIDER === 'google' && !env.GOOGLE_PLACES_API_KEY) {
    throw new Error('PLACES_PROVIDER=google needs GOOGLE_PLACES_API_KEY');
  }
  if (env.PLAY_BILLING_PROVIDER === 'google' && !env.GOOGLE_PLAY_PACKAGE_NAME) {
    throw new Error('PLAY_BILLING_PROVIDER=google needs GOOGLE_PLAY_PACKAGE_NAME');
  }
  if (env.PLAY_INTEGRITY_PROVIDER === 'google' && !env.GOOGLE_PLAY_PACKAGE_NAME) {
    throw new Error('PLAY_INTEGRITY_PROVIDER=google needs GOOGLE_PLAY_PACKAGE_NAME');
  }
  if (env.APP_ENV === 'production' && env.PLACES_PROVIDER === 'mock') {
    throw new Error('PLACES_PROVIDER=mock is not allowed in production');
  }
  if (
    env.DIGILOCKER_PROVIDER === 'messagecentral' &&
    (!env.MESSAGE_CENTRAL_EKYC_API_KEY || !env.MESSAGE_CENTRAL_EKYC_CUSTOMER_ID)
  ) {
    throw new Error(
      'DIGILOCKER_PROVIDER=messagecentral needs MESSAGE_CENTRAL_EKYC_API_KEY and MESSAGE_CENTRAL_EKYC_CUSTOMER_ID',
    );
  }
  if (env.DIGILOCKER_PROVIDER === 'messagecentral' && !env.PUBLIC_API_URL) {
    throw new Error('DIGILOCKER_PROVIDER=messagecentral needs PUBLIC_API_URL (the return page)');
  }
  if (env.APP_ENV === 'production' && env.DIGILOCKER_PROVIDER === 'mock') {
    throw new Error('DIGILOCKER_PROVIDER=mock is not allowed in production');
  }
  if (
    env.VIDEO_PROVIDER === 'hms' &&
    !(env.HMS_ACCESS_KEY && env.HMS_APP_SECRET && env.HMS_TEMPLATE_ID && env.HMS_SUBDOMAIN)
  ) {
    throw new Error(
      'VIDEO_PROVIDER=hms needs HMS_ACCESS_KEY, HMS_APP_SECRET, HMS_TEMPLATE_ID and HMS_SUBDOMAIN',
    );
  }
  if (env.APP_ENV === 'production' && env.VIDEO_PROVIDER === 'mock') {
    throw new Error('VIDEO_PROVIDER=mock is not allowed in production');
  }
  if (!env.AWS_ACCESS_KEY_ID !== !env.AWS_SECRET_ACCESS_KEY)
    throw new Error('AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be set together');
  if (env.APP_ENV === 'production' && env.LIVENESS_PROVIDER === 'mock') {
    throw new Error('LIVENESS_PROVIDER=mock is not allowed in production');
  }
  if (env.APP_ENV === 'production' && env.IMAGE_MODERATION_PROVIDER === 'mock') {
    throw new Error('IMAGE_MODERATION_PROVIDER=mock is not allowed in production');
  }
  if (
    env.PAYMENTS_PROVIDER === 'razorpay' &&
    !(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET)
  ) {
    throw new Error(
      'PAYMENTS_PROVIDER=razorpay needs RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET',
    );
  }
  if (env.APP_ENV === 'production' && env.PAYMENTS_PROVIDER === 'mock') {
    throw new Error('PAYMENTS_PROVIDER=mock is not allowed in production');
  }
  if (env.APP_ENV === 'production' && env.PLAY_INTEGRITY_PROVIDER === 'mock') {
    throw new Error('PLAY_INTEGRITY_PROVIDER=mock is not allowed in production');
  }
  if (env.APP_ENV !== 'local' && env.PLAY_BILLING_PROVIDER === 'mock') {
    throw new Error('PLAY_BILLING_PROVIDER=mock is not allowed outside local development');
  }
  if (
    env.APP_ENV === 'production' &&
    !(env.R2_ENDPOINT && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY)
  ) {
    throw new Error(
      'R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required in production',
    );
  }
  if (env.EMAIL_PROVIDER === 'resend' && !(env.RESEND_API_KEY && env.EMAIL_FROM)) {
    throw new Error('EMAIL_PROVIDER=resend needs RESEND_API_KEY and EMAIL_FROM');
  }
  if (env.APP_ENV === 'production' && env.EMAIL_PROVIDER === 'mock') {
    throw new Error('EMAIL_PROVIDER=mock is not allowed in production');
  }
  if (env.APP_ENV === 'production' && env.WEB_APP_URL?.startsWith('http:')) {
    throw new Error('WEB_APP_URL must be https in production');
  }
  if (env.APP_ENV === 'production' && env.SMS_PROVIDER === 'mock') {
    throw new Error('SMS_PROVIDER=mock is not allowed in production');
  }
  const smsProblem = smsSettingsProblem(env);
  if (smsProblem) throw new Error(smsProblem);
  if (env.APP_ENV !== 'local') {
    if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required outside local development');
    if (!env.SUPABASE_JWT_ISSUER || !(env.SUPABASE_JWKS_URL || env.SUPABASE_JWT_SECRET)) {
      throw new Error(
        'SUPABASE_JWT_ISSUER and SUPABASE_JWKS_URL (or SUPABASE_JWT_SECRET) are required outside local development',
      );
    }
    if (!env.SEND_SMS_HOOK_SECRETS) {
      throw new Error('SEND_SMS_HOOK_SECRETS is required outside local development');
    }
    if (!env.HASH_PEPPER) throw new Error('HASH_PEPPER is required outside local development');
    if (!env.FIELD_ENCRYPTION_KEY)
      throw new Error('FIELD_ENCRYPTION_KEY is required outside local development');
    if (!env.PUBLIC_API_URL)
      throw new Error('PUBLIC_API_URL is required outside local development');
    // Message Central sends no webhook (its result is polled), so it has no secret to set.
    if (!env.DIGILOCKER_WEBHOOK_SECRETS && env.DIGILOCKER_PROVIDER !== 'messagecentral')
      throw new Error('DIGILOCKER_WEBHOOK_SECRETS is required outside local development');
    // Work/college email links open the web app (T3.3).
    if (!env.WEB_APP_URL) throw new Error('WEB_APP_URL is required outside local development');
    // Profile photos (T2.10): without Storage the photo routes answer 503 and nobody can finish
    // their profile, so a deploy without it is a misconfiguration.
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)
      throw new Error(
        'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required outside local development',
      );
    if (env.LOCAL_IP_RATE_LIMIT_PER_MINUTE !== undefined)
      throw new Error('LOCAL_IP_RATE_LIMIT_PER_MINUTE is for local test runs only');
  }
  return env;
}
