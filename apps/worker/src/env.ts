import { hostname } from 'node:os';
import { z } from 'zod';
import { smsSettingsProblem } from '@flatrimony/texting';

/** Worker configuration (docs/03 §5.2). Secrets come from Secret Manager in Cloud Run. */
const Env = z
  .object({
    NODE_ENV: z.enum(['production', 'development', 'test']).default('development'),
    APP_ENV: z.enum(['local', 'staging', 'production']).default('local'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    /** Error reports (docs/runbooks/monitoring.md), as the API's. Empty or unset: nothing is sent. */
    SENTRY_DSN: z
      .string()
      .trim()
      .transform((v) => v || undefined)
      .pipe(z.url().optional())
      .optional(),
    /** Direct connection (not the transaction pooler): jobs may hold a transaction for a while. */
    DATABASE_URL_DIRECT: z.string().min(1).optional(),
    DATABASE_URL: z.string().min(1).optional(),
    /**
     * Storage tasks (the photo upload sweep, a launch gate) need both: required outside local, where
     * a missing value would silently switch the sweep off.
     */
    SUPABASE_URL: z.url().optional(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
    /**
     * The routing service (apps/routing, Valhalla). Without it commute zones are the radius
     * approximation until it is configured (the daily refresh then redraws them).
     */
    ROUTING_URL: z.url().optional(),
    /**
     * Retrying texts to trusted contacts (T5.6) needs the API's field key (the numbers and the
     * links' tokens are encrypted with it) and the web app's origin (the share page). Without both
     * the retries are skipped (the API's own first try still goes out).
     */
    FIELD_ENCRYPTION_KEY: z.string().min(1).optional(),
    WEB_APP_URL: z.url().optional(),
    /**
     * Who sends those texts (T16.1): the same settings as the API, whose own first try failed. With
     * the mock (the default) nothing is retried outside local: it would mark texts sent that
     * nobody received.
     */
    SMS_PROVIDER: z.enum(['mock', 'whatsapp', 'message_central']).default('mock'),
    WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
    WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),
    WHATSAPP_OTP_TEMPLATE: z.string().min(1).optional(),
    WHATSAPP_TEMPLATE_LANGUAGE: z.string().min(1).optional(),
    WHATSAPP_API_VERSION: z.string().min(1).optional(),
    WHATSAPP_SAFETY_VISIT_TEMPLATE: z.string().min(1).optional(),
    WHATSAPP_SAFETY_SOS_TEMPLATE: z.string().min(1).optional(),
    MESSAGE_CENTRAL_CUSTOMER_ID: z.string().min(1).optional(),
    MESSAGE_CENTRAL_KEY: z.string().min(1).optional(),
    MESSAGE_CENTRAL_SENDER_ID: z.string().min(1).optional(),
    MESSAGE_CENTRAL_OTP_MESSAGE: z.string().min(1).optional(),
    MESSAGE_CENTRAL_TEMPLATE_ID: z.string().min(1).optional(),
    MESSAGE_CENTRAL_ENTITY_ID: z.string().min(1).optional(),
    /**
     * Push delivery (T5.7): 'mock' until the Expo account and EAS project exist (T1.12, Blocked);
     * 'expo' sends through Expo Push (EXPO_ACCESS_TOKEN when the project enforces push security).
     */
    PUSH_PROVIDER: z.enum(['mock', 'expo']).default('mock'),
    EXPO_ACCESS_TOKEN: z.string().min(1).optional(),
    /**
     * 100ms live video tours (T16.4): with VIDEO_PROVIDER=hms the worker closes the rooms of tours
     * that ran out of time (the same settings as the API).
     */
    VIDEO_PROVIDER: z.enum(['none', 'mock', 'hms']).optional(),
    HMS_ACCESS_KEY: z.string().min(1).optional(),
    HMS_APP_SECRET: z.string().min(1).optional(),
    HMS_TEMPLATE_ID: z.string().min(1).optional(),
    HMS_SUBDOMAIN: z
      .string()
      .regex(/^[A-Za-z0-9-]+$/)
      .optional(),
    HMS_ROLE: z.string().min(1).optional(),
    /**
     * Walkthrough videos in Cloudflare R2 (the same settings as the API): an account's purge removes
     * its videos there. Without them they are counted on the purge's audit line instead.
     */
    R2_ENDPOINT: z.url().optional(),
    R2_REGION: z.string().min(1).default('auto'),
    R2_ACCESS_KEY_ID: z.string().min(1).optional(),
    R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    R2_BUCKET: z.string().min(1).default('r2-walkthroughs'),
    /** Google Play (the same settings as the API): refunds made there end what they paid for. */
    PLAY_BILLING_PROVIDER: z.enum(['none', 'mock', 'google']).optional(),
    GOOGLE_PLAY_PACKAGE_NAME: z.string().min(1).optional(),
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: z.string().min(1).optional(),
    /**
     * Usage events for PostHog (PRD §11; docs/runbooks/analytics.md), only of members who allowed
     * them. The project key ("phc_…"); empty or unset: nothing is sent.
     */
    POSTHOG_KEY: z
      .string()
      .trim()
      .transform((v) => v || undefined)
      .pipe(
        z
          .string()
          .regex(/^phc_[A-Za-z0-9]+$/)
          .optional(),
      )
      .optional(),
    POSTHOG_HOST: z.url({ protocol: /^https$/ }).default('https://eu.i.posthog.com'),
    /** Cloud Run sets these for jobs; they name the worker in job locks. */
    CLOUD_RUN_EXECUTION: z.string().optional(),
    CLOUD_RUN_TASK_INDEX: z.string().optional(),
    CLOUD_RUN_TASK_ATTEMPT: z.string().optional(),
    /**
     * Stop claiming new jobs after this long. At most 9 minutes: the Cloud Run task timeout is 10,
     * and a run must end well before a lock counts as stale (15 minutes).
     */
    WORKER_BUDGET_SECONDS: z.coerce.number().int().min(10).max(540).default(480),
  })
  .transform((env, ctx) => {
    const databaseUrl = env.DATABASE_URL_DIRECT ?? env.DATABASE_URL;
    if (env.APP_ENV !== 'local' && !(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY))
      ctx.addIssue({
        code: 'custom',
        path: ['SUPABASE_URL'],
        message: 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required outside local',
      });
    const smsProblem = smsSettingsProblem(env);
    if (smsProblem) ctx.addIssue({ code: 'custom', message: smsProblem });
    if (
      env.VIDEO_PROVIDER === 'hms' &&
      !(env.HMS_ACCESS_KEY && env.HMS_APP_SECRET && env.HMS_TEMPLATE_ID && env.HMS_SUBDOMAIN)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['HMS_ACCESS_KEY'],
        message:
          'VIDEO_PROVIDER=hms needs HMS_ACCESS_KEY, HMS_APP_SECRET, HMS_TEMPLATE_ID, HMS_SUBDOMAIN',
      });
    if (env.PLAY_BILLING_PROVIDER === 'google' && !env.GOOGLE_PLAY_PACKAGE_NAME)
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_PLAY_PACKAGE_NAME'],
        message: 'PLAY_BILLING_PROVIDER=google needs GOOGLE_PLAY_PACKAGE_NAME',
      });
    if (!databaseUrl) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL_DIRECT (or DATABASE_URL) is required',
      });
      return z.NEVER;
    }
    return { ...env, databaseUrl };
  });

export type WorkerEnv = z.infer<typeof Env>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const parsed = Env.safeParse(source);
  if (!parsed.success) {
    // Names only: values may be secrets.
    const names = parsed.error.issues.map((i) => i.path.join('.') || i.message).join(', ');
    throw new Error(`Invalid worker configuration: ${names}`);
  }
  return parsed.data;
}

/**
 * The lock holder name: the Cloud Run execution, task and attempt (a retried task is a different
 * holder), or the host and process.
 */
export function workerId(env: WorkerEnv, pid = process.pid, host = hostname()): string {
  return env.CLOUD_RUN_EXECUTION
    ? `${env.CLOUD_RUN_EXECUTION}/${env.CLOUD_RUN_TASK_INDEX ?? '0'}/${env.CLOUD_RUN_TASK_ATTEMPT ?? '0'}`
    : `${host}-${pid}`;
}
