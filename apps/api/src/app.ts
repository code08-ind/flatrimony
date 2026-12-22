import { homeChatRoutes } from './modules/stays/home-chat-routes.js';
import type { HomeChatRepository } from './modules/stays/home-chat-repository.js';
import { banAppealRoutes } from './modules/ban-appeals/routes.js';
import type { BanAppealsRepository } from './modules/ban-appeals/repository.js';
import { randomBytes } from 'node:crypto';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { HEADERS, IDEMPOTENCY_TTL_MS } from '@flatrimony/shared';
import type { Env } from './env.js';
import { authPlugin, createJwtVerifier, type JwtVerifier } from './plugins/auth.js';
import type { SessionLookup } from './modules/auth/sessions.js';
import { errorsPlugin } from './plugins/errors.js';
import { idempotencyPlugin } from './plugins/idempotency.js';
import { rateLimitPlugin } from './plugins/rate-limit.js';
import {
  memoryIdempotencyStore,
  memoryRateLimitStore,
  type IdempotencyStore,
  type RateLimitStore,
} from './lib/stores.js';
import type { ErrorReporter } from '@flatrimony/error-reporting';
import { loggerOptions, requestLogPlugin } from './plugins/logging.js';
import { genReqId } from './plugins/request-id.js';
import { healthRoutes, v1SystemRoutes } from './modules/system/routes.js';
import { devSmsOutboxRoutes, sendSmsHookRoutes } from './modules/auth-hooks/routes.js';
import {
  createSafetyTexter,
  createSmsProvider,
  isMockSafetyTexter,
  isMockSmsProvider,
  type SafetyTexter,
  type SmsProvider,
} from '@flatrimony/texting';
import { devSafetyOutboxRoutes, safetyRoutes } from './modules/safety/routes.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { moderationRoutes } from './modules/moderation/routes.js';
import { privacyRoutes } from './modules/privacy/routes.js';
import { adminRoutes } from './modules/admin/routes.js';
import { waitlistRoutes } from './modules/waitlist/routes.js';
import type { WaitlistRepository } from './modules/waitlist/repository.js';
import type { AdminRepository } from './modules/admin/repository.js';
import type { PrivacyRepository } from './modules/privacy/repository.js';
import type { ModerationRepository } from './modules/moderation/repository.js';
import type { NotificationsRepository } from './modules/notifications/repository.js';
import type { SafetyRepository } from './modules/safety/repository.js';
import { parseWebhookSecrets } from './lib/standard-webhooks.js';
import { createIdentifierHasher, ephemeralPepper } from './lib/hashing.js';
import { memoryBansRepository, type BansRepository } from './modules/auth/bans.js';
import { createSendSmsGate, otpGuardRoutes } from './modules/auth/otp-guard.js';
import { memoryOtpChannelPrefs, type OtpChannelPrefs } from './modules/auth/otp-channel.js';
import {
  createPhoneChangeGate,
  memoryPhoneChangeRepository,
  phoneChangeRoutes,
  type PhoneChangeRepository,
} from './modules/auth/phone-change.js';
import { refuseSuspendedWrites } from './plugins/suspension.js';
import { memorySlidingWindowStore, type SlidingWindowStore } from './lib/sliding-window.js';
import { inMemorySystemRepository, type SystemRepository } from './modules/system/repository.js';
import { meRoutes } from './modules/me/routes.js';
import { profilePhotoJob, type MediaUploadsRepository } from './modules/me/media-uploads.js';
import { listingPhotoJob } from './modules/listings/photo-job.js';
import { chatPhotoJob } from './modules/chat/photo-job.js';
import { moveInPhotoJob } from './modules/stays/photo-job.js';
import { mockImageModerator, type ImageModerator } from './lib/image-moderation.js';
import { AWS_LIVENESS_NAME, awsLivenessProvider } from './modules/verification/liveness-aws.js';
import { awsImageModerator } from './lib/image-moderation-aws.js';
import { createRekognitionClient } from './lib/aws-rekognition.js';
import type { MediaJob, MediaKind, MediaRunner } from './lib/media-runner.js';
import {
  createFieldCipher,
  ephemeralFieldKey,
  parseFieldKey,
  type FieldCipher,
} from '@flatrimony/field-crypto';
import type { IdentifierHasher } from './lib/hashing.js';
import { devDigiLockerRoutes } from './modules/verification/dev-routes.js';
import { messageCentralDigiLockerProvider } from './modules/verification/messagecentral.js';
import { digilockerReturnRoutes } from './modules/verification/return-route.js';
import { devLivenessRoutes } from './modules/verification/selfie-dev-routes.js';
import {
  livenessCompleteRoutes,
  livenessWebhookRoutes,
  mockLivenessProvider,
  selfieRoutes,
  type LivenessProvider,
  type MockLiveness,
  type SelfieRepository,
} from './modules/verification/selfie.js';
import {
  mockDigiLockerProvider,
  type DigiLockerProvider,
  type MockDigiLocker,
} from './modules/verification/provider.js';
import type { VerificationRepository } from './modules/verification/repository.js';
import { digilockerWebhookRoutes, verificationRoutes } from './modules/verification/routes.js';
import type { MeRepository } from './modules/me/repository.js';
import type { PhotoStorage } from './lib/photo-storage.js';
import { cachedIdToken } from '@flatrimony/routing';
import { createCommutePreview, type CommutePreview } from './lib/commute-preview.js';
import {
  googlePlacesProvider,
  mockPlacesProvider,
  type PlacesProvider,
} from './modules/places/provider.js';
import { placesRoutes } from './modules/places/routes.js';
import type { ListingRepository } from './modules/listings/repository.js';
import {
  googleIntegrityVerifier,
  mockIntegrityVerifier,
  type IntegrityVerifier,
} from './lib/integrity.js';
import { s3VideoStorage, type VideoStorage } from './lib/video-storage.js';
import { listingRoutes } from './modules/listings/routes.js';
import { createEmailProvider, isMockEmailProvider, type EmailProvider } from './lib/email.js';
import type { DiscoveryRepository } from './modules/discovery/repository.js';
import { discoveryRoutes } from './modules/discovery/routes.js';
import type { SwipeRepository } from './modules/discovery/swipes-repository.js';
import type { ChatRepository } from './modules/chat/repository.js';
import { chatRoutes } from './modules/chat/routes.js';
import {
  devVideoRoutes,
  mockVideoProvider,
  videoTourRoutes,
  type MockVideo,
  type VideoProvider,
  type VideoTourRepository,
} from './modules/video-tours/routes.js';
import { hmsConfig } from '@flatrimony/video-hms';
import { hmsVideoProvider } from './modules/video-tours/hms.js';
import type { SharingRepository } from './modules/chat/sharing-repository.js';
import { sharingRoutes } from './modules/chat/sharing-routes.js';
import type { MeetupsRepository } from './modules/chat/meetups-repository.js';
import { meetupsRoutes } from './modules/chat/meetups-routes.js';
import type { StaysRepository } from './modules/stays/repository.js';
import type { ReviewsRepository } from './modules/stays/reviews-repository.js';
import type { MoveInRepository } from './modules/stays/move-in-repository.js';
import { moveInRoutes } from './modules/stays/move-in-routes.js';
import type { DepositsRepository } from './modules/stays/deposits-repository.js';
import { depositsRoutes } from './modules/stays/deposits-routes.js';
import type { AgreementsRepository } from './modules/stays/agreements-repository.js';
import { agreementsRoutes } from './modules/stays/agreements-routes.js';
import type { ChoresRepository } from './modules/stays/chores-repository.js';
import { choresRoutes } from './modules/stays/chores-routes.js';
import type { BillsRepository } from './modules/stays/bills-repository.js';
import { billsRoutes } from './modules/stays/bills-routes.js';
import type { NudgesRepository } from './modules/stays/nudges-repository.js';
import { nudgesRoutes } from './modules/stays/nudges-routes.js';
import type { ReplacementsRepository } from './modules/stays/replacements-repository.js';
import { replacementsRoutes } from './modules/stays/replacements-routes.js';
import type { PaymentsRepository } from './modules/payments/repository.js';
import { paymentsRoutes } from './modules/payments/routes.js';
import { mockPaymentProvider } from './modules/payments/provider.js';
import {
  googlePlayClient,
  mockPlayClient,
  type PlayBillingClient,
} from './modules/payments/play-client.js';
import { playBillingRoutes } from './modules/payments/play-routes.js';
import { razorpayPaymentProvider } from './modules/payments/razorpay.js';
import { staysRoutes } from './modules/stays/routes.js';
import { swipeRoutes } from './modules/discovery/swipes-routes.js';
import type { EmailVerificationRepository } from './modules/verification/email-repository.js';
import {
  devEmailOutboxRoutes,
  emailVerificationRoutes,
} from './modules/verification/email-routes.js';

export interface BuildOptions {
  env: Env;
  systemRepo?: SystemRepository;
  /** Overrides the verifier built from env (tests). */
  jwtVerifier?: JwtVerifier;
  /** Session revocation check (Postgres auth.sessions in server.ts, cached; docs/05 §2). */
  sessionLookup?: SessionLookup;
  /** A store, or one built with the app's bucket hash (Postgres in server.ts, docs/04 §6.9). */
  rateLimitStore?:
    | RateLimitStore
    | ((deps: {
        hash: (bucket: string) => Buffer;
        onError: (err: Error) => void;
      }) => RateLimitStore);
  /** A store, or one built with the app's field cipher (Postgres in server.ts). */
  idempotencyStore?: IdempotencyStore | ((deps: { cipher: FieldCipher }) => IdempotencyStore);
  now?: () => number;
  /** OTP SMS provider (defaults to the one named by SMS_PROVIDER; tests inject their own). */
  smsProvider?: SmsProvider;
  /** Where codes should go, shared by every instance (default: in memory). */
  otpChannels?: (deps: { hasher: IdentifierHasher }) => OtpChannelPrefs;
  /** Ban appeals from the sign-in screen (Postgres; docs/07 S5). */
  banAppealsRepo?: BanAppealsRepository;
  /** Banned identities (Postgres in server.ts; in-memory default). */
  bansRepo?: BansRepository;
  /** FR-AUTH-03 phone-number change grants (Postgres in server.ts). */
  phoneChangeRepo?: PhoneChangeRepository;
  /** OTP counters (sliding windows; in-memory default). */
  otpStore?: SlidingWindowStore;
  /** Profiles and consents (Postgres in server.ts). Without it the /v1/me routes are not served. */
  meRepo?: MeRepository;
  /**
   * DigiLocker verifications (Postgres in server.ts), built with the app's identifier hasher and
   * field cipher. Without it (or meRepo) the verification routes are not served.
   */
  verificationRepo?: (deps: {
    hasher: IdentifierHasher;
    cipher: FieldCipher;
  }) => VerificationRepository;
  /** Listings (Postgres in server.ts), built with the field cipher (addresses). Not served without it. */
  listingRepo?: (deps: { cipher: FieldCipher }) => ListingRepository;
  /** Listing photos (the `listing-photos` bucket; Supabase Storage in server.ts). */
  listingPhotoStorage?: PhotoStorage;
  /** Walkthrough videos (default: R2 from the R2_* settings, if set). */
  videoStorage?: VideoStorage;
  /** Play Integrity (default: from PLAY_INTEGRITY_PROVIDER). */
  integrity?: IntegrityVerifier;
  /** Work/college email verification (Postgres in server.ts). Not served without it (or meRepo). */
  emailVerificationRepo?: EmailVerificationRepository;
  /** Discovery reads (Postgres in server.ts). Not served without it (or meRepo). */
  discoveryRepo?: DiscoveryRepository;
  /** Swipes and matches (Postgres in server.ts). Served with discoveryRepo. */
  swipeRepo?: SwipeRepository;
  /** Matches and messages (Postgres in server.ts). */
  chatRepo?: ChatRepository;
  /** Live video tours (Postgres in server.ts); without it tours are off. */
  videoTourRepo?: VideoTourRepository;
  /** Video provider (default: from VIDEO_PROVIDER; null turns tours off). */
  videoProvider?: VideoProvider | null;
  /** Sharing numbers and addresses in a chat (Postgres in server.ts), with the field cipher. */
  sharingRepo?: (deps: { cipher: FieldCipher }) => SharingRepository;
  /** Meet-ups and "Still interested?" (Postgres in server.ts). */
  meetupsRepo?: MeetupsRepository;
  staysRepo?: StaysRepository;
  reviewsRepo?: ReviewsRepository;
  moveInRepo?: MoveInRepository;
  depositsRepo?: DepositsRepository;
  agreementsRepo?: AgreementsRepository;
  choresRepo?: ChoresRepository;
  /** Bills and UPI IDs (Postgres in server.ts), built with the field cipher (UPI IDs). */
  billsRepo?: (deps: { cipher: FieldCipher }) => BillsRepository;
  nudgesRepo?: NudgesRepository;
  /** The home chat (FR-CHAT-10). */
  homeChatRepo?: HomeChatRepository;
  replacementsRepo?: (deps: { cipher: FieldCipher }) => ReplacementsRepository;
  paymentsRepo?: PaymentsRepository;
  /** Google Play Developer API client (T16.8); built from env when not given. */
  playBillingClient?: PlayBillingClient;
  /** Move-in log photos (bucket `move-in-logs`). */
  moveInStorage?: PhotoStorage;
  /** Photos sent in chats (FR-CHAT-02; the chat-images bucket). */
  chatImageStorage?: PhotoStorage;
  /** Trusted contacts, safety sessions and SOS (Postgres in server.ts), built with the field cipher. */
  safetyRepo?: (deps: { cipher: FieldCipher }) => SafetyRepository;
  /** Data export and account deletion (Postgres in server.ts). */
  privacyRepo?: PrivacyRepository;
  /** The `data-exports` bucket (Supabase Storage in server.ts). */
  exportStorage?: PhotoStorage;
  /** Reports, blocks and unmatching (Postgres in server.ts). */
  moderationRepo?: ModerationRepository;
  /** The admin API (Postgres in server.ts), with the hasher (bans) and the cipher (reveals). */
  adminRepo?: (deps: { hasher: IdentifierHasher; cipher: FieldCipher }) => AdminRepository;
  /** In-app notifications, devices and push settings (Postgres in server.ts). */
  notificationsRepo?: NotificationsRepository;
  /** The Phase 0 waitlist (Postgres in server.ts), with the field cipher. Not served without it. */
  waitlistRepo?: (deps: { cipher: FieldCipher }) => WaitlistRepository;
  /** Texts to trusted contacts (default: the mock; the vendor waits on DLT, T0.6). */
  safetyTexter?: SafetyTexter;
  /** Email sender (default: from EMAIL_PROVIDER; tests inject their own). */
  emailProvider?: EmailProvider;
  /** DigiLocker provider (default: from DIGILOCKER_PROVIDER; tests inject their own). */
  digilocker?: DigiLockerProvider;
  /** Selfie checks (Postgres in server.ts); without it the selfie check is off. */
  selfieRepo?: SelfieRepository;
  /** Liveness provider (default: from LIVENESS_PROVIDER; null turns the selfie check off). */
  livenessProvider?: LivenessProvider | null;
  /** Profile photo storage (Supabase Storage in server.ts; tests inject a memory store). */
  photoStorage?: PhotoStorage;
  /** Photos waiting to be processed (T1.14, private.media_uploads). */
  mediaUploadsRepo?: MediaUploadsRepository;
  /** The automatic photo check (default: from IMAGE_MODERATION_PROVIDER; tests inject their own). */
  imageModerator?: ImageModerator | null;
  /**
   * The background runner for them (lib/media-runner.ts), built from the jobs; started when the
   * app is ready and stopped when it closes. Tests build one they can run by hand.
   */
  mediaRunner?: (deps: {
    jobs: Partial<Record<MediaKind, MediaJob>>;
    log: FastifyBaseLogger;
  }) => MediaRunner;
  /** Place search (default: from PLACES_PROVIDER; tests inject their own). */
  placesProvider?: PlacesProvider;
  /** Commute zone previews (default: from ROUTING_URL, radius approximation without it). */
  commutePreview?: CommutePreview;
  /** Capture logs (tests assert that no personal data is logged). */
  logStream?: { write(line: string): void };
  /** Sentry, when it is set up (server.ts): every line logged at error level goes there too. */
  errorReporter?: ErrorReporter;
}

/** Place search from env: Google with its key, or the mock (never a silent fallback). */
function placesFromEnv(env: Env, repo: SystemRepository): PlacesProvider {
  if (env.PLACES_PROVIDER === 'google') {
    if (!env.GOOGLE_PLACES_API_KEY)
      throw new Error('PLACES_PROVIDER=google needs GOOGLE_PLACES_API_KEY');
    return googlePlacesProvider({ apiKey: env.GOOGLE_PLACES_API_KEY });
  }
  return mockPlacesProvider(async (locale) => (await repo.referenceData(locale)).areas);
}

/** Message Central's DigiLocker from env (never a silent fallback to the mock). */
function messageCentralFromEnv(env: Env, now?: () => number): DigiLockerProvider {
  if (
    !env.MESSAGE_CENTRAL_EKYC_API_KEY ||
    !env.MESSAGE_CENTRAL_EKYC_CUSTOMER_ID ||
    !env.PUBLIC_API_URL
  )
    throw new Error(
      'DIGILOCKER_PROVIDER=messagecentral needs its API key, customer id and PUBLIC_API_URL',
    );
  return messageCentralDigiLockerProvider({
    apiKey: env.MESSAGE_CENTRAL_EKYC_API_KEY,
    customerId: env.MESSAGE_CENTRAL_EKYC_CUSTOMER_ID,
    redirectionUrl: `${env.PUBLIC_API_URL.replace(/\/+$/, '')}/digilocker/return`,
    ...(now ? { now } : {}),
  });
}

/** Builds the JWT verifier from env; undefined when auth is not configured (local only). */
export function verifierFromEnv(env: Env): JwtVerifier | undefined {
  if (!env.SUPABASE_JWT_ISSUER || !(env.SUPABASE_JWKS_URL || env.SUPABASE_JWT_SECRET))
    return undefined;
  return createJwtVerifier({
    issuer: env.SUPABASE_JWT_ISSUER,
    ...(env.SUPABASE_JWKS_URL ? { jwksUrl: env.SUPABASE_JWKS_URL } : {}),
    ...(env.SUPABASE_JWT_SECRET ? { secret: env.SUPABASE_JWT_SECRET } : {}),
  });
}

/** Never log PII (docs/03 §13.1): headers that may carry tokens or phone numbers are redacted. */
const REDACT = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["idempotency-key"]',
  'req.headers["x-flatrimony-proxy-secret"]',
  'body.phone',
  'body.otp',
  'body.email',
  'body.contact',
  'body.token',
  'body.integrityToken',
  'body.device.deviceId',
  'body.device.pushToken',
  'body.device.integrityToken',
];

export async function buildApp({
  env,
  systemRepo,
  jwtVerifier,
  sessionLookup,
  rateLimitStore,
  idempotencyStore,
  now,
  smsProvider,
  otpChannels,
  banAppealsRepo,
  bansRepo,
  phoneChangeRepo,
  otpStore,
  meRepo,
  verificationRepo,
  emailVerificationRepo,
  emailProvider,
  discoveryRepo,
  swipeRepo,
  chatRepo,
  videoTourRepo,
  videoProvider,
  sharingRepo,
  meetupsRepo,
  staysRepo,
  reviewsRepo,
  moveInRepo,
  depositsRepo,
  agreementsRepo,
  choresRepo,
  billsRepo,
  nudgesRepo,
  homeChatRepo,
  replacementsRepo,
  paymentsRepo,
  playBillingClient,
  moveInStorage,
  chatImageStorage,
  imageModerator,
  safetyRepo,
  safetyTexter,
  notificationsRepo,
  moderationRepo,
  adminRepo,
  waitlistRepo,
  privacyRepo,
  exportStorage,
  listingRepo,
  listingPhotoStorage,
  videoStorage,
  integrity,
  digilocker,
  selfieRepo,
  livenessProvider,
  photoStorage,
  mediaUploadsRepo,
  mediaRunner,
  commutePreview,
  placesProvider,
  logStream,
  errorReporter,
}: BuildOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      ...loggerOptions(errorReporter),
      level: logStream ? 'debug' : env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
      redact: REDACT,
      ...(logStream ? { stream: logStream } : {}),
    },
    genReqId,
    requestIdHeader: false,
    // One line per request, without its address (plugins/logging.ts), instead of Fastify's two.
    logController: new LogController({
      requestIdLogLabel: 'requestId',
      disableRequestLogging: true,
    }),
    bodyLimit: 100 * 1024, // docs/03 §14: body ≤ 100 KB
    // Trust exactly TRUST_PROXY_HOPS proxies (hop 0 = the nearest), never the client-supplied rest.
    trustProxy: (_address: string, hop: number) => hop < env.TRUST_PROXY_HOPS,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addHook('onSend', async (req, reply) => {
    reply.header(HEADERS.requestId, req.id);
    reply.header('x-content-type-options', 'nosniff');
    // No other site may embed API responses (CORS requests from our sites are not affected).
    reply.header('cross-origin-resource-policy', 'same-origin');
  });

  await app.register(errorsPlugin);
  await app.register(requestLogPlugin);
  // Browsers may call the API only from listed origins (web app, admin, local previews). Native apps
  // send no Origin and are unaffected. No credentials: tokens travel in the Authorization header.
  await app.register(cors, {
    origin: env.CORS_ALLOWED_ORIGINS.length > 0 ? env.CORS_ALLOWED_ORIGINS : false,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: [
      'authorization',
      'content-type',
      'idempotency-key',
      'if-match',
      // `respond-async`: chat and move-in photos processed in the background (docs/05 §8.9).
      'prefer',
      'x-app-platform',
      'x-app-version',
      'x-request-id',
    ],
    exposedHeaders: [
      'retry-after',
      'x-request-id',
      'etag',
      'ratelimit-limit',
      'ratelimit-remaining',
      'ratelimit-reset',
      'idempotent-replayed',
      'location',
    ],
    maxAge: 600,
  });
  const verifier = jwtVerifier ?? verifierFromEnv(env);
  // Outside local development a signed-out token must stop working (docs/05 §2): no app without
  // the session check (server.ts passes the Postgres one).
  if (verifier && !sessionLookup && env.APP_ENV !== 'local')
    throw new Error('the session revocation check is required outside local development');
  await app.register(authPlugin, {
    ...(verifier ? { verifier } : {}),
    ...(sessionLookup ? { sessions: sessionLookup } : {}),
  });
  // Bucket names and stored responses go to Postgres only hashed and encrypted (migration 0050):
  // HASH_PEPPER and FIELD_ENCRYPTION_KEY are required outside local (throwaway ones locally).
  const hasher = createIdentifierHasher(env.HASH_PEPPER ?? ephemeralPepper());
  const cipher = createFieldCipher(
    env.FIELD_ENCRYPTION_KEY ? parseFieldKey(env.FIELD_ENCRYPTION_KEY) : ephemeralFieldKey(),
  );
  let lastStoreWarning = 0;
  const limiter =
    typeof rateLimitStore === 'function'
      ? rateLimitStore({
          hash: (bucket) => hasher('rate_bucket', bucket),
          // At most one warning a minute while the shared counters are out of reach.
          onError: (err) => {
            const t = Date.now();
            if (t - lastStoreWarning < 60_000) return;
            lastStoreWarning = t;
            app.log.warn({ err: err.name }, 'rate-limit store unavailable; counting in memory');
          },
        })
      : (rateLimitStore ?? memoryRateLimitStore());
  await app.register(rateLimitPlugin, {
    store: limiter,
    ...(env.WEB_PROXY_SECRET ? { trustedProxySecret: env.WEB_PROXY_SECRET } : {}),
    ...(env.LOCAL_IP_RATE_LIMIT_PER_MINUTE
      ? { globalPerIpLimit: env.LOCAL_IP_RATE_LIMIT_PER_MINUTE }
      : {}),
    ...(now ? { now } : {}),
  });
  await app.register(idempotencyPlugin, {
    store:
      typeof idempotencyStore === 'function'
        ? idempotencyStore({ cipher })
        : (idempotencyStore ?? memoryIdempotencyStore(IDEMPOTENCY_TTL_MS)),
    ...(now ? { now } : {}),
  });

  const repo = systemRepo ?? inMemorySystemRepository();
  await app.register(healthRoutes, { repo });
  await app.register(v1SystemRoutes, { prefix: '/v1', repo });

  // OTP guard (T2.3). Identifiers are HMAC'd with HASH_PEPPER (required outside local; a throwaway
  // pepper locally, so local bans by hash do not survive a restart).
  const bans = bansRepo ?? memoryBansRepository();
  const otpCounters = otpStore ?? memorySlidingWindowStore();
  const phoneChanges = phoneChangeRepo ?? memoryPhoneChangeRepository();
  // Where the next code should go (WhatsApp or SMS): said to the guard, read by the Send SMS hook.
  const channelPrefs =
    otpChannels?.({ hasher }) ?? memoryOtpChannelPrefs({ hasher, ...(now ? { now } : {}) });
  await app.register(otpGuardRoutes, {
    prefix: '/v1',
    hasher,
    bans,
    store: otpCounters,
    ...(typeof rateLimitStore === 'function' ? { shared: limiter } : {}),
    channels: channelPrefs,
    ...(now ? { now } : {}),
  });

  // Account and consents (T2.5). Needs Postgres: the rules live in database constraints.
  // DigiLocker identity verification (T3.1). The verified name is encrypted with the field cipher
  // (FIELD_ENCRYPTION_KEY, built above).
  const dlProvider: DigiLockerProvider =
    digilocker ??
    (env.DIGILOCKER_PROVIDER === 'messagecentral'
      ? messageCentralFromEnv(env, now)
      : mockDigiLockerProvider({
          publicApiUrl: env.PUBLIC_API_URL ?? 'http://localhost:8080',
          ...(now ? { now } : {}),
        }));
  // Webhook keys (required outside local); locally a throwaway one that only the mock knows.
  const dlKeys = env.DIGILOCKER_WEBHOOK_SECRETS
    ? parseWebhookSecrets(env.DIGILOCKER_WEBHOOK_SECRETS)
    : [randomBytes(32)];
  const verifications = meRepo && verificationRepo ? verificationRepo({ hasher, cipher }) : null;

  // Photos processed in the background (T1.14): the runner lives as long as the app. Each kind
  // runs where its storage is configured (profile photos, listing photos).
  const listings = listingRepo ? listingRepo({ cipher }) : undefined;
  // One Rekognition client for photo moderation and the selfie check (T16.3), made when used.
  let rekognitionClient: ReturnType<typeof createRekognitionClient> | undefined;
  const rekognition = () =>
    (rekognitionClient ??= createRekognitionClient({
      region: env.AWS_REGION,
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    }));
  // The automatic photo check (FR-BIO-07): none until a vendor is chosen (Blocked); the mock
  // stands in for tests (refused in production).
  const moderator =
    imageModerator !== undefined
      ? imageModerator
      : env.IMAGE_MODERATION_PROVIDER === 'mock'
        ? mockImageModerator()
        : env.IMAGE_MODERATION_PROVIDER === 'aws'
          ? awsImageModerator(rekognition())
          : null;
  const mediaJobs: Partial<Record<MediaKind, MediaJob>> = {
    ...(meRepo && photoStorage
      ? {
          profile_photo: profilePhotoJob({
            repo: meRepo,
            photos: photoStorage,
            log: app.log,
            moderator,
          }),
        }
      : {}),
    ...(listings && listingPhotoStorage
      ? {
          listing_photo: listingPhotoJob({
            repo: listings,
            photos: listingPhotoStorage,
            log: app.log,
            moderator,
          }),
        }
      : {}),
    ...(chatRepo && chatImageStorage
      ? {
          chat_photo: chatPhotoJob({
            repo: chatRepo,
            store: chatImageStorage,
            log: app.log,
            moderator,
          }),
        }
      : {}),
    ...(moveInRepo && moveInStorage
      ? {
          move_in_photo: moveInPhotoJob({
            repo: moveInRepo,
            store: moveInStorage,
            log: app.log,
            moderator,
          }),
        }
      : {}),
  };
  const media =
    mediaUploadsRepo && mediaRunner && Object.keys(mediaJobs).length > 0
      ? mediaRunner({ jobs: mediaJobs, log: app.log })
      : undefined;
  if (media) {
    app.addHook('onReady', async () => media.start());
    app.addHook('onClose', async () => media.stop());
  }

  if (meRepo) {
    await app.register(meRoutes, {
      prefix: '/v1',
      repo: meRepo,
      ...(photoStorage ? { photos: photoStorage } : {}),
      ...(mediaUploadsRepo ? { uploads: mediaUploadsRepo } : {}),
      ...(media ? { media } : {}),
      ...(verifications ? { verifiedName: (id: string) => verifications.verifiedName(id) } : {}),
      commutePreview:
        commutePreview ??
        createCommutePreview({
          routingUrl: env.ROUTING_URL,
          // The routing service is private on Cloud Run: call it with a Google ID token.
          ...(env.APP_ENV === 'local' ? {} : { token: cachedIdToken() }),
          onRoutingError: (err) =>
            app.log.warn(
              { err: err.message, retryable: err.retryable },
              'routing failed; approximating',
            ),
        }),
      bans,
      hasher,
      ...(now ? { now } : {}),
    });
  }

  if (meRepo && verifications) {
    await app.register(verificationRoutes, {
      prefix: '/v1',
      repo: verifications,
      me: meRepo,
      provider: dlProvider,
      ...(now ? { now } : {}),
    });
    if (dlProvider.pollsResult) await app.register(digilockerReturnRoutes);
    await app.register(digilockerWebhookRoutes, {
      repo: verifications,
      provider: dlProvider,
      keys: dlKeys,
      ...(now ? { now } : {}),
    });
    // The mock's consent page: local development, or an explicit opt-in on a test environment
    // (production refuses the mock provider).
    if (
      isMockDigiLocker(dlProvider) &&
      env.APP_ENV !== 'production' &&
      (env.APP_ENV === 'local' || env.DIGILOCKER_MOCK_CONSENT_PAGE === 'true')
    )
      await app.register(devDigiLockerRoutes, {
        mock: dlProvider,
        key: dlKeys[0]!,
        local: env.APP_ENV === 'local' && env.NODE_ENV !== 'production',
        ...(now ? { now } : {}),
      });
  }

  // The selfie liveness check (FR-VER-04): only with a provider (the vendor is Blocked; the mock
  // stands in locally and on test environments, never in production).
  // AWS Rekognition Face Liveness (T16.3): the selfie is compared with the member's approved photos.
  const awsLiveness = (): LivenessProvider => {
    if (!photoStorage || !selfieRepo)
      throw new Error('LIVENESS_PROVIDER=aws needs photo storage and the selfie repository');
    return awsLivenessProvider({
      client: rekognition(),
      webAppUrl: env.WEB_APP_URL ?? 'http://localhost:3000',
      minConfidence: env.LIVENESS_MIN_CONFIDENCE,
      minSimilarity: env.FACE_MATCH_MIN_SIMILARITY,
      loadPhotos: async (ref) => {
        const paths = await selfieRepo.approvedPhotoPaths(AWS_LIVENESS_NAME, ref);
        const files = await Promise.all(paths.map((path) => photoStorage.download(path)));
        return files.filter((f): f is Buffer => f !== null);
      },
      ...(now ? { now } : {}),
    });
  };
  const liveness: LivenessProvider | null =
    livenessProvider !== undefined
      ? livenessProvider
      : (env.LIVENESS_PROVIDER ?? (env.APP_ENV === 'local' ? 'mock' : 'none')) === 'mock'
        ? mockLivenessProvider({ publicApiUrl: env.PUBLIC_API_URL ?? 'http://localhost:8080' })
        : env.LIVENESS_PROVIDER === 'aws'
          ? awsLiveness()
          : null;
  if (meRepo && selfieRepo && liveness) {
    // A real provider signs its webhooks with a configured secret: without one every webhook
    // would be refused, so the API does not start. The mock signs with a throwaway key.
    if (!env.LIVENESS_WEBHOOK_SECRETS && !isMockLiveness(liveness) && !liveness.clientCompletes)
      throw new Error('LIVENESS_WEBHOOK_SECRETS is required for a real liveness provider');
    const keys = env.LIVENESS_WEBHOOK_SECRETS
      ? parseWebhookSecrets(env.LIVENESS_WEBHOOK_SECRETS)
      : [randomBytes(32)];
    await app.register(selfieRoutes, {
      prefix: '/v1',
      repo: selfieRepo,
      me: meRepo,
      provider: liveness,
    });
    if (liveness.clientCompletes)
      // No webhooks (AWS Rekognition): the check page reports it is done.
      await app.register(livenessCompleteRoutes, {
        prefix: '/v1',
        repo: selfieRepo,
        provider: liveness,
      });
    else
      await app.register(livenessWebhookRoutes, {
        repo: selfieRepo,
        provider: liveness,
        keys,
        ...(now ? { now } : {}),
      });
    if (isMockLiveness(liveness) && env.APP_ENV !== 'production')
      await app.register(devLivenessRoutes, {
        mock: liveness,
        key: keys[0]!,
        ...(now ? { now } : {}),
      });
  }

  // Work and college email verification (T3.3). Links open the web app's confirm page.
  if (meRepo && emailVerificationRepo) {
    const mailer =
      emailProvider ??
      createEmailProvider(
        env.EMAIL_PROVIDER,
        env.RESEND_API_KEY && env.EMAIL_FROM
          ? { apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, replyTo: env.EMAIL_REPLY_TO }
          : undefined,
      );
    await app.register(emailVerificationRoutes, {
      prefix: '/v1',
      repo: emailVerificationRepo,
      me: meRepo,
      email: mailer,
      hasher,
      webAppUrl: env.WEB_APP_URL ?? 'http://localhost:3000',
      ...(now ? { now } : {}),
    });
    if (env.APP_ENV === 'local' && env.NODE_ENV !== 'production' && isMockEmailProvider(mailer))
      await app.register(devEmailOutboxRoutes, { provider: mailer });
  }

  // Walkthrough videos: owners add them, seekers and moderators watch them.
  const videos =
    videoStorage ??
    (env.R2_ENDPOINT && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY
      ? s3VideoStorage({
          endpoint: env.R2_ENDPOINT,
          region: env.R2_REGION,
          accessKeyId: env.R2_ACCESS_KEY_ID,
          secretAccessKey: env.R2_SECRET_ACCESS_KEY,
          bucket: env.R2_BUCKET,
        })
      : undefined);

  // Discovery (T4.4): decks, lists, map pins, empty hints and other members' profiles.
  if (discoveryRepo) {
    await app.register(discoveryRoutes, {
      prefix: '/v1',
      repo: discoveryRepo,
      ...(photoStorage ? { photos: photoStorage } : {}),
      ...(listingPhotoStorage ? { listingPhotos: listingPhotoStorage } : {}),
      ...(videos ? { videos } : {}),
      ...(now ? { now } : {}),
    });
    if (swipeRepo)
      await app.register(swipeRoutes, {
        prefix: '/v1',
        repo: discoveryRepo,
        swipes: swipeRepo,
        ...(photoStorage ? { photos: photoStorage } : {}),
        ...(paymentsRepo ? { movePass: (id: string) => paymentsRepo.hasMovePass(id) } : {}),
        ...(now ? { now } : {}),
      });
  }

  // Matches and messages (T5.2).
  if (chatRepo)
    await app.register(chatRoutes, {
      prefix: '/v1',
      repo: chatRepo,
      ...(photoStorage ? { photos: photoStorage } : {}),
      ...(chatImageStorage ? { chatImages: chatImageStorage } : {}),
      ...(mediaUploadsRepo && media ? { uploads: mediaUploadsRepo, media } : {}),
      moderator,
      ...(now ? { now } : {}),
    });

  // Live video tours in chat (FR-SAFE-06): only with a video provider (100ms; the mock stands in
  // locally, never in production).
  if (videoTourRepo) {
    const videoKind = env.VIDEO_PROVIDER ?? (env.APP_ENV === 'local' ? 'mock' : 'none');
    const video =
      videoProvider !== undefined
        ? videoProvider
        : videoKind === 'mock'
          ? mockVideoProvider({ publicApiUrl: env.PUBLIC_API_URL ?? 'http://localhost:8080' })
          : videoKind === 'hms'
            ? hmsVideoProvider(hmsConfig(env))
            : null;
    if (video) {
      await app.register(videoTourRoutes, {
        prefix: '/v1',
        repo: videoTourRepo,
        provider: video,
        ...(now ? { now } : {}),
      });
      if ('isOpen' in video && env.APP_ENV !== 'production')
        await app.register(devVideoRoutes, { mock: video as MockVideo });
    }
  }

  // Sharing a number or the flat's address in a chat (T5.4).
  if (sharingRepo)
    await app.register(sharingRoutes, {
      prefix: '/v1',
      repo: sharingRepo({ cipher }),
      // The cover photo of a room shown in a person match (T5.4 follow-up).
      ...(listingPhotoStorage ? { photos: listingPhotoStorage } : {}),
    });

  // Pehli Mulaqat: meet-ups and "Still interested?" (T5.5).
  if (meetupsRepo)
    await app.register(meetupsRoutes, {
      prefix: '/v1',
      repo: meetupsRepo,
      ...(now ? { now } : {}),
    });

  // A home's shared tools (v1.1; FR-PASS, FR-MOVE, FR-HOME, FR-REPL): a suspended member reads them only.
  await app.register(async (home) => {
    if (meRepo)
      refuseSuspendedWrites(
        home,
        async (id) => (await meRepo.profileState(id))?.suspendedUntil ?? null,
      );
    if (staysRepo && reviewsRepo)
      await home.register(staysRoutes, { prefix: '/v1', repo: staysRepo, reviews: reviewsRepo });
    if (depositsRepo) await home.register(depositsRoutes, { prefix: '/v1', repo: depositsRepo });
    if (agreementsRepo)
      await home.register(agreementsRoutes, { prefix: '/v1', repo: agreementsRepo });
    if (choresRepo) await home.register(choresRoutes, { prefix: '/v1', repo: choresRepo });
    if (billsRepo) await home.register(billsRoutes, { prefix: '/v1', repo: billsRepo({ cipher }) });
    if (nudgesRepo) await home.register(nudgesRoutes, { prefix: '/v1', repo: nudgesRepo });
    // The home chat (FR-CHAT-10): a group chat for the people living in a stay.
    if (homeChatRepo) await home.register(homeChatRoutes, { prefix: '/v1', repo: homeChatRepo });
    if (replacementsRepo)
      await home.register(replacementsRoutes, {
        prefix: '/v1',
        repo: replacementsRepo({ cipher }),
      });

    if (moveInRepo)
      await home.register(moveInRoutes, {
        prefix: '/v1',
        repo: moveInRepo,
        ...(moveInStorage ? { photos: moveInStorage } : {}),
        ...(mediaUploadsRepo && media ? { uploads: mediaUploadsRepo, media } : {}),
        moderator,
        ...(now ? { now } : {}),
      });
  });

  // Payments (v1.1, FR-PAY): mock provider only until the Razorpay account exists. Outside local
  // the routes need the webhook secret (no secret, no payments).
  const paymentsSecret =
    env.RAZORPAY_WEBHOOK_SECRET ??
    (env.APP_ENV === 'local' ? 'local-razorpay-webhook-secret' : undefined);
  // PAYMENTS_PROVIDER=razorpay (T16.7) uses the real API; env.ts has checked its three values.
  const paymentProvider =
    env.PAYMENTS_PROVIDER === 'none'
      ? null
      : env.PAYMENTS_PROVIDER === 'razorpay' && env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET
        ? razorpayPaymentProvider({
            keyId: env.RAZORPAY_KEY_ID,
            keySecret: env.RAZORPAY_KEY_SECRET,
          })
        : mockPaymentProvider();
  const playProvider = env.PLAY_BILLING_PROVIDER ?? (env.APP_ENV === 'local' ? 'mock' : 'none');
  if (paymentsRepo && (paymentsSecret || !paymentProvider))
    await app.register(paymentsRoutes, {
      prefix: '/v1',
      repo: paymentsRepo,
      provider: paymentProvider,
      webhookSecret: paymentsSecret ?? '',
      onSale: !!paymentProvider || playProvider !== 'none',
      mockCheckout: env.APP_ENV === 'local' && env.PAYMENTS_PROVIDER === 'mock',
    });
  // Google Play Billing for the Android app (T16.8): its own order and verify routes.
  if (paymentsRepo && (playBillingClient || playProvider !== 'none')) {
    if (playProvider === 'google' && !env.GOOGLE_PLAY_PACKAGE_NAME)
      throw new Error('PLAY_BILLING_PROVIDER=google needs GOOGLE_PLAY_PACKAGE_NAME');
    await app.register(playBillingRoutes, {
      prefix: '/v1',
      repo: paymentsRepo,
      client:
        playBillingClient ??
        (playProvider === 'google'
          ? googlePlayClient({
              packageName: env.GOOGLE_PLAY_PACKAGE_NAME!,
              serviceAccountJson: env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
            })
          : mockPlayClient()),
      skus: {
        move_pass_30d: env.PLAY_SKU_MOVE_PASS_30D,
        listing_boost_7d: env.PLAY_SKU_LISTING_BOOST_7D,
      },
    });
  }

  // Safety: trusted contacts, live location sharing, SOS and the contacts' page (T5.6).
  if (safetyRepo) {
    const texter =
      safetyTexter ??
      createSafetyTexter(env, {
        onFallback: (error) =>
          app.log.warn({ error }, 'WhatsApp safety text failed; sending by SMS'),
      });
    await app.register(safetyRoutes, {
      prefix: '/v1',
      repo: safetyRepo({ cipher }),
      texter,
      webAppUrl: env.WEB_APP_URL ?? 'http://localhost:3000',
    });
    if (env.APP_ENV === 'local' && env.NODE_ENV !== 'production' && isMockSafetyTexter(texter))
      await app.register(devSafetyOutboxRoutes, { texter });
  }

  // Changing the phone number: the old number confirmed here, the new one by Auth (FR-AUTH-03).
  await app.register(phoneChangeRoutes, {
    prefix: '/v1',
    repo: phoneChanges,
    hasher,
    ...(now ? { now } : {}),
  });

  // Data export and account deletion (T6.5).
  if (privacyRepo)
    await app.register(privacyRoutes, {
      prefix: '/v1',
      repo: privacyRepo,
      ...(exportStorage ? { exportStorage } : {}),
      ...(now ? { now } : {}),
    });

  // The admin API and members' appeals (T6.2).
  if (adminRepo)
    await app.register(adminRoutes, {
      prefix: '/v1',
      repo: adminRepo({ hasher, cipher }),
      ...(paymentProvider ? { payments: paymentProvider } : {}),
      ...(chatImageStorage ? { chatImages: chatImageStorage } : {}),
      ...(photoStorage ? { profilePhotos: photoStorage } : {}),
      ...(listingPhotoStorage ? { listingPhotos: listingPhotoStorage } : {}),
      ...(videos ? { videos } : {}),
      ...(now ? { now } : {}),
    });

  // Reports, blocks and unmatching (T5.8).
  if (moderationRepo) await app.register(moderationRoutes, { prefix: '/v1', repo: moderationRepo });
  // The Phase 0 waitlist (T0.4): no account; the contact is hashed and encrypted.
  if (waitlistRepo)
    await app.register(waitlistRoutes, {
      prefix: '/v1',
      repo: waitlistRepo({ cipher }),
      hasher,
      isArea: async (slug) => (await repo.referenceData('en')).areas.some((a) => a.slug === slug),
    });

  // Notifications: the in-app centre, devices and push settings (T5.7).
  if (notificationsRepo)
    await app.register(notificationRoutes, { prefix: '/v1', repo: notificationsRepo, hasher });

  // Listings for their owners (T3.5). The address is encrypted with FIELD_ENCRYPTION_KEY.
  if (listings) {
    if (env.PLAY_INTEGRITY_PROVIDER === 'google' && !env.GOOGLE_PLAY_PACKAGE_NAME)
      throw new Error('PLAY_INTEGRITY_PROVIDER=google needs GOOGLE_PLAY_PACKAGE_NAME');
    await app.register(listingRoutes, {
      prefix: '/v1',
      repo: listings,
      ...(listingPhotoStorage ? { photos: listingPhotoStorage } : {}),
      ...(mediaUploadsRepo ? { uploads: mediaUploadsRepo } : {}),
      ...(media ? { media } : {}),
      ...(videos ? { videos } : {}),
      integrity:
        integrity ??
        (env.PLAY_INTEGRITY_PROVIDER === 'google'
          ? googleIntegrityVerifier({
              packageName: env.GOOGLE_PLAY_PACKAGE_NAME!,
              serviceAccountJson: env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
              allowTestResponses: env.APP_ENV !== 'production',
              now,
            })
          : mockIntegrityVerifier(now)),
      ...(now ? { now } : {}),
    });
  }

  // Place search for the office/college picker (T2.8): the vendor key stays server-side.
  await app.register(placesRoutes, {
    prefix: '/v1',
    provider: placesProvider ?? placesFromEnv(env, repo),
  });

  // Supabase Auth Send SMS hook (only when its secret is configured; required outside local).
  const sms =
    smsProvider ??
    createSmsProvider(env, {
      onFallback: (error) => app.log.warn({ error }, 'WhatsApp code failed; sending by SMS'),
    });
  // A banned member's appeal from the sign-in screen (docs/07 S5): a code to the banned number.
  if (banAppealsRepo)
    await app.register(banAppealRoutes, { prefix: '/v1', repo: banAppealsRepo, hasher, sms });
  if (env.SEND_SMS_HOOK_SECRETS) {
    const keys = parseWebhookSecrets(env.SEND_SMS_HOOK_SECRETS);
    await app.register(sendSmsHookRoutes, {
      keys,
      provider: sms,
      channels: channelPrefs,
      gate: createSendSmsGate({ hasher, bans, store: otpCounters, ...(now ? { now } : {}) }),
      phoneChange: createPhoneChangeGate({
        repo: phoneChanges,
        hasher,
        ...(now ? { now } : {}),
      }),
      ...(now ? { nowSeconds: () => Math.floor(now() / 1000) } : {}),
    });
  }
  if (env.APP_ENV === 'local' && env.NODE_ENV !== 'production' && isMockSmsProvider(sms)) {
    await app.register(devSmsOutboxRoutes, { provider: sms });
  }

  return app;
}

const isMockLiveness = (p: LivenessProvider): p is MockLiveness =>
  'complete' in p && typeof (p as MockLiveness).complete === 'function';

const isMockDigiLocker = (p: DigiLockerProvider): p is MockDigiLocker =>
  'complete' in p && typeof (p as MockDigiLocker).complete === 'function';
