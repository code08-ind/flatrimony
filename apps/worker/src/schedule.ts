/**
 * What each run does (docs/04 §11). `tick` (every 5 minutes) and `daily` (02:30 IST) are started by
 * Cloud Scheduler (infra/terraform/modules/platform, used by envs/staging and envs/prod). Job kinds and tasks are added by the tasks that
 * need them: `commute.compute` (T2.9) is here; `media.process` (photo processing off the request
 * path), reminders and purges (M5/M6) come with theirs. Listing expiry and its reminder (T3.10) run
 * on every tick; spent work/college email links (T3.3) are purged daily.
 */
import { cachedIdToken } from '@flatrimony/routing';
import type { WorkerEnv } from './env.js';
import { COMMUTE_KIND, commuteJob, commuteRefresh, type RoutingConfig } from './jobs/commute.js';
import type { AnyJobDefinition, Task } from './runner.js';
import { r2Videos, supabaseObjects, supabaseStorage } from './storage.js';
import {
  deckCacheRetention,
  EXPORT_KIND,
  exportExpiry,
  exportJob,
  PURGE_KIND,
  purgeJob,
  swipeRetention,
  homeChatRetention,
  cardImpressionRetention,
} from './tasks/privacy.js';
import { photoUploadSweep } from './tasks/photo-uploads.js';
import { listingExpiry, listingExpiryReminders } from './tasks/listing-expiry.js';
import { emailLinkPurge, studentBadgeExpiry } from './tasks/email-links.js';
import { meetupCompletion, meetupReminders, staleProposals } from './tasks/meetups.js';
import { plannedMoveOuts } from './tasks/leaves.js';
import { googleVoidedPurchases, playRefundSync } from './tasks/play-refunds.js';
import { reviewRoundsOpen, reviewRoundsReveal } from './tasks/reviews.js';
import { moveInRetention } from './tasks/move-in-retention.js';
import { createFieldCipher, parseFieldKey } from '@flatrimony/field-crypto';
import { emailProviderFromEnv } from '@flatrimony/texting';
import { safetyAlertRetries, safetyPurge } from './tasks/safety.js';
import { notificationPush } from './tasks/notifications.js';
import { chatPurge } from './tasks/chat-purge.js';
import { brokerRisk } from './tasks/broker-risk.js';
import { apiStorePurge } from './tasks/api-stores.js';
import { posthogSender, usageAnalytics } from './tasks/analytics.js';
import { paymentEventPurge } from './tasks/payment-events.js';
import { paymentRecordPurge } from './tasks/payment-records.js';
import { hmsConfig, hmsProvider } from '@flatrimony/video-hms';
import { videoRoomSweep } from './tasks/video-rooms.js';
import { expoPushSender, mockPushSender } from './push.js';

/** How the worker reaches the routing service: a Google ID token on Cloud Run, none locally. */
export function routingFor(env: WorkerEnv): RoutingConfig {
  return {
    url: env.ROUTING_URL,
    ...(env.APP_ENV === 'local' ? {} : { token: cachedIdToken() }),
  };
}

/** Job kinds this worker runs. Unknown kinds are retried, then dead with an alert. */
export function jobsFor(env: WorkerEnv): Record<string, AnyJobDefinition> {
  const jobs: Record<string, AnyJobDefinition> = { [COMMUTE_KIND]: commuteJob(routingFor(env)) };
  // Data exports and account purges (T6.5) work on Storage: they need its settings (required
  // outside local). Unregistered locally without them, their jobs wait and are retried.
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    const store = supabaseObjects(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    jobs[EXPORT_KIND] = exportJob(store);
    // Walkthrough videos live in Cloudflare R2 (T3.6), reached with the API's own R2 settings.
    const videos =
      env.R2_ENDPOINT && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY
        ? r2Videos({
            endpoint: env.R2_ENDPOINT,
            region: env.R2_REGION,
            accessKeyId: env.R2_ACCESS_KEY_ID,
            secretAccessKey: env.R2_SECRET_ACCESS_KEY,
            bucket: env.R2_BUCKET,
          })
        : undefined;
    jobs[PURGE_KIND] = purgeJob(store, videos);
  }
  return jobs;
}

export function tasksFor(env: WorkerEnv): {
  tasks: Record<'tick' | 'daily', Task[]>;
  skipped: string[];
} {
  const skipped: string[] = [];
  // Ended chats are purged 90 days after an unmatch, 12 months after any other close (T5.8).
  // Broker signals → risk score → pause pending review (T6.4, docs/04 §11; the threshold is the
  // founder's).
  // Chat photos go with the purged chat when Storage is configured (FR-CHAT-02).
  const chatImages =
    env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? supabaseObjects(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
      : undefined;
  // The student badge ends with the course (FR-VER-05).
  const daily: Task[] = [
    commuteRefresh(),
    emailLinkPurge(),
    studentBadgeExpiry(),
    chatPurge(undefined, chatImages),
    brokerRisk(),
  ];
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    daily.push(photoUploadSweep(supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)));
    // Move-in logs 2 years after the stay ended (v1.1, T12.4; docs/04 §12).
    daily.push(moveInRetention(supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)));
  } else skipped.push('photos.sweep-uploads', 'exports.expire', 'move_in.purge');
  // Retention (T6.5; docs/04 §12): passed swipes after 90 days.
  daily.push(swipeRetention());
  // Home chats 12 months after their stay ended (FR-CHAT-10).
  daily.push(homeChatRetention());
  // Card impressions after the new-member boost's 14 days (migration 0051).
  daily.push(cardImpressionRetention());
  // Payment records 8 years after their financial year; their events sooner if the setting says so.
  daily.push(paymentRecordPurge(), paymentEventPurge());
  // Remind first, then expire: a listing never expires without its reminder having had a chance.
  // Meet-ups (T5.5): reminders, unanswered proposals, then "Still interested?" after the meet-up.
  const retriesEmails = env.EMAIL_PROVIDER !== 'mock' || env.APP_ENV === 'local';
  const tick: Task[] = [
    // Deck caches older than a day (T6.5; docs/04 §12).
    deckCacheRetention(),
    // The API's spent rate-limit counters and day-old idempotent responses (migration 0050).
    apiStorePurge(),
    // Exports past their 7 days (T6.5), every tick: a 24-hour download link signed near the end
    // stops working within minutes of the expiry, when its files go.
    ...(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? [exportExpiry(supabaseObjects(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY))]
      : []),
    listingExpiryReminders(),
    listingExpiry(),
    meetupReminders(),
    staleProposals(),
    meetupCompletion(),
    // Stays: planned move-outs whose day is over, before the rounds they may open.
    plannedMoveOuts(),
    // Stays (v1.1): review rounds open on their day and are revealed after 14 days.
    reviewRoundsOpen(),
    reviewRoundsReveal(),
    // Safety (T5.6): retry emails first (while their session is live), then end and purge.
    // Never the mock outside local: it would mark emails sent that nobody received.
    ...(env.FIELD_ENCRYPTION_KEY && env.WEB_APP_URL && retriesEmails
      ? [
          safetyAlertRetries({
            cipher: createFieldCipher(parseFieldKey(env.FIELD_ENCRYPTION_KEY)),
            email: emailProviderFromEnv(env),
            webAppUrl: env.WEB_APP_URL,
          }),
        ]
      : []),
    safetyPurge(),
    // Refunds made in Google Play end the pass or boost they paid for (T16.8).
    ...(env.PLAY_BILLING_PROVIDER === 'google' && env.GOOGLE_PLAY_PACKAGE_NAME
      ? [
          playRefundSync(
            googleVoidedPurchases({
              packageName: env.GOOGLE_PLAY_PACKAGE_NAME,
              serviceAccountJson: env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
            }),
          ),
        ]
      : []),
    // Video tours (T16.4): close the 100ms rooms of tours that ended or ran out of time.
    ...(env.VIDEO_PROVIDER === 'hms' ? [videoRoomSweep(hmsProvider(hmsConfig(env)))] : []),
    // Push (T5.7) after them: everything the tasks above notified goes out on this same tick. Never the
    // mock in production (it would mark pushes sent that nobody got).
    ...(env.PUSH_PROVIDER === 'expo'
      ? [
          notificationPush({
            sender: expoPushSender(
              env.EXPO_ACCESS_TOKEN ? { accessToken: env.EXPO_ACCESS_TOKEN } : {},
            ),
          }),
        ]
      : env.APP_ENV === 'production'
        ? []
        : [notificationPush({ sender: mockPushSender() })]),
    // Usage events (PRD §11) after the pushes: PostHog being slow never holds up a notification.
    ...(env.POSTHOG_KEY
      ? [usageAnalytics(posthogSender({ key: env.POSTHOG_KEY, host: env.POSTHOG_HOST }))]
      : []),
  ];
  if (env.VIDEO_PROVIDER !== 'hms') skipped.push('video.close-rooms');
  if (!env.POSTHOG_KEY) skipped.push('analytics.send');
  if (env.PLAY_BILLING_PROVIDER !== 'google') skipped.push('payments.play-refunds');
  if (env.PUSH_PROVIDER !== 'expo' && env.APP_ENV === 'production')
    skipped.push('notifications.push');
  if (!(env.FIELD_ENCRYPTION_KEY && env.WEB_APP_URL && retriesEmails))
    skipped.push('safety.alerts');
  return { tasks: { tick, daily }, skipped };
}
