import { startErrorReporting } from '@flatrimony/error-reporting';
import { buildApp } from './app.js';
import { loadEnv } from './env.js';
import { createDatabase } from './lib/db.js';
import { createMediaRunner } from './lib/media-runner.js';
import { pgMediaUploads } from './modules/me/media-uploads.js';
import { supabaseReviewSignIn } from './modules/auth/review-code.js';
import { pgOtpChannelPrefs } from './modules/auth/otp-channel.js';
import { pgIdempotencyStore, pgRateLimitStore } from './lib/pg-stores.js';
import { pgSystemRepository } from './modules/system/pg-repository.js';
import { pgBansRepository } from './modules/auth/bans.js';
import { pgPhoneChangeRepository } from './modules/auth/phone-change.js';
import { cachedSessionLookup, pgSessionLookup } from './modules/auth/sessions.js';
import { pgMeRepository } from './modules/me/repository.js';
import { pgVerificationRepository } from './modules/verification/repository.js';
import { pgSelfieRepository } from './modules/verification/selfie.js';
import { pgEmailVerificationRepository } from './modules/verification/email-repository.js';
import { pgDiscoveryRepository } from './modules/discovery/repository.js';
import { pgSwipeRepository } from './modules/discovery/swipes-repository.js';
import { pgVideoTourRepository } from './modules/video-tours/routes.js';
import { pgChatRepository } from './modules/chat/repository.js';
import { pgSharingRepository } from './modules/chat/sharing-repository.js';
import { pgMeetupsRepository } from './modules/chat/meetups-repository.js';
import { pgStaysRepository } from './modules/stays/repository.js';
import { pgReviewsRepository } from './modules/stays/reviews-repository.js';
import { pgMoveInRepository } from './modules/stays/move-in-repository.js';
import { pgDepositsRepository } from './modules/stays/deposits-repository.js';
import { pgAgreementsRepository } from './modules/stays/agreements-repository.js';
import { pgChoresRepository } from './modules/stays/chores-repository.js';
import { pgBillsRepository } from './modules/stays/bills-repository.js';
import { pgNudgesRepository } from './modules/stays/nudges-repository.js';
import { pgHomeChatRepository } from './modules/stays/home-chat-repository.js';
import { pgBanAppealsRepository } from './modules/ban-appeals/repository.js';
import { pgReplacementsRepository } from './modules/stays/replacements-repository.js';
import { pgPaymentsRepository } from './modules/payments/repository.js';
import { pgSafetyRepository } from './modules/safety/repository.js';
import { pgNotificationsRepository } from './modules/notifications/repository.js';
import { pgModerationRepository } from './modules/moderation/repository.js';
import { pgPrivacyRepository } from './modules/privacy/repository.js';
import { pgAdminRepository } from './modules/admin/repository.js';
import { pgWaitlistRepository } from './modules/waitlist/repository.js';
import { pgListingRepository } from './modules/listings/repository.js';
import { supabasePhotoStorage } from './lib/photo-storage.js';
import { restrictImageDecoders } from './lib/image.js';
import { IDEMPOTENCY_TTL_MS } from '@flatrimony/shared';

const env = loadEnv();
// Before anything can fail: a crash at startup is reported too.
const errorReporter = startErrorReporting({
  service: 'api',
  dsn: env.SENTRY_DSN,
  environment: env.APP_ENV,
  release: env.K_REVISION,
});
// Only JPEG and WebP decoders may read uploaded bytes (review T2.10).
restrictImageDecoders();
// Without DATABASE_URL (local only, enforced by loadEnv) the API serves in-memory defaults
// and /readyz reports the database as skipped.
const db = env.DATABASE_URL ? createDatabase(env.DATABASE_URL) : undefined;
const app = await buildApp({
  env,
  errorReporter,
  ...(db
    ? {
        systemRepo: pgSystemRepository(db),
        bansRepo: pgBansRepository(db),
        phoneChangeRepo: pgPhoneChangeRepository(db),
        // A signed-out or revoked session's token stops working (docs/05 §2).
        sessionLookup: cachedSessionLookup(pgSessionLookup(db)),
        // Shared by every instance (docs/04 §6.9): limits hold and retries replay across them.
        otpChannels: (deps) => pgOtpChannelPrefs(db, deps),
        rateLimitStore: (deps) => pgRateLimitStore(db, deps),
        idempotencyStore: ({ cipher }) =>
          pgIdempotencyStore(db, { cipher, ttlMs: IDEMPOTENCY_TTL_MS }),
        meRepo: pgMeRepository(db),
        mediaUploadsRepo: pgMediaUploads(db),
        // Photos are processed by this instance right after the confirm (T1.14).
        mediaRunner: (deps) => createMediaRunner({ db, ...deps }),
        verificationRepo: (deps) => pgVerificationRepository(db, deps),
        emailVerificationRepo: pgEmailVerificationRepository(db),
        selfieRepo: pgSelfieRepository(db),
        discoveryRepo: pgDiscoveryRepository(db),
        swipeRepo: pgSwipeRepository(db),
        chatRepo: pgChatRepository(db),
        videoTourRepo: pgVideoTourRepository(db),
        sharingRepo: (deps) => pgSharingRepository(db, deps),
        meetupsRepo: pgMeetupsRepository(db),
        staysRepo: pgStaysRepository(db),
        reviewsRepo: pgReviewsRepository(db),
        moveInRepo: pgMoveInRepository(db),
        depositsRepo: pgDepositsRepository(db),
        agreementsRepo: pgAgreementsRepository(db),
        choresRepo: pgChoresRepository(db),
        billsRepo: (deps) => pgBillsRepository(db, deps),
        nudgesRepo: pgNudgesRepository(db),
        homeChatRepo: pgHomeChatRepository(db),
        banAppealsRepo: pgBanAppealsRepository(db),
        replacementsRepo: (deps) => pgReplacementsRepository(db, deps),
        paymentsRepo: pgPaymentsRepository(db),
        safetyRepo: (deps) => pgSafetyRepository(db, deps),
        notificationsRepo: pgNotificationsRepository(db),
        moderationRepo: pgModerationRepository(db),
        privacyRepo: pgPrivacyRepository(db),
        waitlistRepo: ({ cipher }) => pgWaitlistRepository(db, cipher),
        adminRepo: (deps) => pgAdminRepository(db, deps),
        listingRepo: (deps) => pgListingRepository(db, deps),
      }
    : {}),
  ...(db && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
    ? {
        reviewSignIn: supabaseReviewSignIn(db, env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY),
      }
    : {}),
  ...(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
    ? {
        photoStorage: supabasePhotoStorage(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY),
        listingPhotoStorage: supabasePhotoStorage(
          env.SUPABASE_URL,
          env.SUPABASE_SERVICE_ROLE_KEY,
          'listing-photos',
        ),
        moveInStorage: supabasePhotoStorage(
          env.SUPABASE_URL,
          env.SUPABASE_SERVICE_ROLE_KEY,
          'move-in-logs',
        ),
        // Photos sent in chats (FR-CHAT-02): private, 1-hour signed links for the two members.
        chatImageStorage: supabasePhotoStorage(
          env.SUPABASE_URL,
          env.SUPABASE_SERVICE_ROLE_KEY,
          'chat-images',
        ),
        // Data exports (T6.5): download links work for 24 hours.
        exportStorage: supabasePhotoStorage(
          env.SUPABASE_URL,
          env.SUPABASE_SERVICE_ROLE_KEY,
          'data-exports',
          24 * 60 * 60,
        ),
      }
    : {}),
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await db?.destroy();
  await errorReporter.flush();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: '0.0.0.0', port: env.PORT });
