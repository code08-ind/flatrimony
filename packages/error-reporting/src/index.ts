/**
 * Error reports to Sentry from our servers (docs/03 §13; docs/runbooks/monitoring.md): the API, the
 * worker, and the web and admin apps' servers.
 *
 * - Off without a DSN: nothing is loaded into the process beyond this module, nothing is sent.
 * - Errors only. No tracing, no sessions, no request capture: latency and traffic are Cloud
 *   Monitoring's job, and request data could hold personal details.
 * - Every event is rebuilt from an allow-list (`cleanErrorEvent`) before it leaves.
 */
import * as Sentry from '@sentry/node';
import { cleanErrorEvent } from '@flatrimony/shared';
import { perMinute } from './per-minute.js';

export type Service = 'api' | 'worker' | 'web' | 'admin';
export type Tags = Record<string, string | number | boolean | null | undefined>;

export interface ErrorReporter {
  /** A caught error, with its stack. */
  error(err: unknown, tags?: Tags): void;
  /** A problem with no error object, grouped by its message and `groupBy` tags. */
  problem(message: string, tags?: Tags, groupBy?: string[]): void;
  /** Waits for what is queued; call before the process exits. */
  flush(timeoutMs?: number): Promise<void>;
}

export interface ReportingOptions {
  service: Service;
  dsn: string | undefined;
  environment: string;
  /** What is running: a version or a Cloud Run revision. */
  release?: string | undefined;
  /** Tests only. */
  transport?: Sentry.NodeOptions['transport'];
  /** Events a minute from this process, so that an outage cannot use up the monthly quota. */
  maxPerMinute?: number;
}

const OFF: ErrorReporter = {
  error: () => undefined,
  problem: () => undefined,
  flush: async () => undefined,
};

const cleanTags = (tags: Tags = {}): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tags)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, String(v)]),
  );

export function startErrorReporting(opts: ReportingOptions): ErrorReporter {
  if (!opts.dsn) return OFF;
  const allowed = perMinute(opts.maxPerMinute ?? 30);
  Sentry.initWithoutDefaultIntegrations({
    dsn: opts.dsn,
    environment: opts.environment,
    ...(opts.release ? { release: opts.release } : {}),
    ...(opts.transport ? { transport: opts.transport } : {}),
    initialScope: { tags: { service: opts.service } },
    enableRuntimeChannelInjection: false,
    sendClientReports: false,
    beforeSend: (event) => (allowed() ? cleanErrorEvent(event) : null),
    integrations: [
      Sentry.functionToStringIntegration(),
      Sentry.linkedErrorsIntegration(),
      Sentry.dedupeIntegration(),
      Sentry.nodeContextIntegration(),
      // Report, then exit with an error, as Node does by itself. Next.js (web, admin) handles both
      // itself and keeps serving, so there we only report.
      Sentry.onUncaughtExceptionIntegration(),
      Sentry.onUnhandledRejectionIntegration({
        mode: opts.service === 'web' || opts.service === 'admin' ? 'none' : 'strict',
      }),
    ],
  });
  return {
    error: (err, tags) => {
      Sentry.captureException(err instanceof Error ? err : new Error(String(err)), {
        tags: cleanTags(tags),
      });
    },
    problem: (message, tags, groupBy = []) => {
      Sentry.captureEvent({
        message,
        level: 'error',
        tags: cleanTags(tags),
        fingerprint: [opts.service, message, ...groupBy.map((k) => String(tags?.[k] ?? ''))],
      });
    },
    flush: async (timeoutMs = 2000) => {
      await Sentry.flush(timeoutMs);
    },
  };
}

/** Log fields that may go along as tags: ids of requests and kinds of things, never people. */
const LOG_TAGS = [
  'requestId',
  'route',
  'provider',
  'error',
  'errMessage',
  'event',
  'outcome',
  'reason',
  'kind',
  'task',
  'attempt',
  'code',
  'constraint',
  'table',
  'column',
  'mode',
] as const;

/**
 * Reports a line logged at error level. SOS and safety reports (their own alerts) and the
 * worker's dead-job reminder, repeated every run (its own alert too), are not errors in the code.
 */
export function reportLogLine(
  reporter: ErrorReporter,
  message: string,
  fields: Record<string, unknown> = {},
): void {
  if (typeof fields.event === 'string' && fields.event.startsWith('safety.')) return;
  if (fields.alert === 'jobs.dead') return;
  const { err } = fields;
  const details = {
    ...(typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : {}),
    ...fields,
  };
  const tags: Tags = {};
  for (const key of LOG_TAGS) {
    const value = details[key];
    if (typeof value === 'string' || typeof value === 'number') tags[key] = value;
  }
  if (typeof err === 'string') tags.error = err;
  if (err instanceof Error) return reporter.error(err, tags);
  if (typeof err === 'object' && err !== null && 'type' in err) {
    // A database error reduced to what is safe (the API's loggableError): its code and place.
    const e = err as { type: unknown; code?: unknown; constraint?: unknown; stack?: unknown };
    const error = new Error([message, e.code, e.constraint].filter(Boolean).join(' '));
    error.name = String(e.type);
    if (typeof e.stack === 'string') error.stack = `${error.name}: ${error.message}\n${e.stack}`;
    return reporter.error(error, tags);
  }
  reporter.problem(message, tags, ['task', 'kind', 'provider', 'error']);
}
