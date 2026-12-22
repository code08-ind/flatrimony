/**
 * The API's logs (docs/03 §13.1): one JSON object per line in the shape Cloud Logging reads.
 *
 * - `severity`, `message` and an RFC 3339 `time`: without them every line shows as "default" and
 *   filtering by errors finds nothing.
 * - One line per answered request, with the route's pattern rather than its address: addresses can
 *   hold searches and ids. infra/terraform/modules/platform/monitoring.tf reads `message`,
 *   `route`, `status` and `latencyMs` of it.
 * - Errors by name, cleaned message and stack: a message can quote the input it failed on.
 * - Lines at error level also go to Sentry when it is set up (packages/error-reporting).
 */
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import fp from 'fastify-plugin';
import { cleanErrorText } from '@flatrimony/shared';
import { reportLogLine, type ErrorReporter } from '@flatrimony/error-reporting';

type LoggerOptions = Exclude<NonNullable<FastifyServerOptions['logger']>, boolean>;

const SEVERITY: Record<string, string> = {
  trace: 'DEBUG',
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARNING',
  error: 'ERROR',
  fatal: 'CRITICAL',
};
const ERROR_LEVEL = 50;

/** An error as it may be logged; anything else (loggableError's result, a name) as it is. */
export function serializeError(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const code = (err as { code?: unknown }).code;
  return {
    type: err.name,
    message: cleanErrorText(err.message),
    ...(typeof code === 'string' ? { code } : {}),
    // The frames only: the first lines of a stack repeat the message.
    stack: (err.stack ?? '')
      .split('\n')
      .filter((line) => /^\s+at /.test(line))
      .join('\n'),
  };
}

export function loggerOptions(reporter?: ErrorReporter): LoggerOptions {
  return {
    messageKey: 'message',
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    formatters: {
      level: (label, level) => ({ severity: SEVERITY[label] ?? 'DEFAULT', level }),
    },
    // Fastify's type wants an object back; pino takes any value.
    serializers: { err: serializeError as never },
    hooks: {
      logMethod(args, method, level) {
        if (reporter && level >= ERROR_LEVEL) {
          const [first, second] = args as unknown[];
          const fields = typeof first === 'object' && first !== null ? first : {};
          const message = typeof first === 'string' ? first : String(second ?? 'error');
          try {
            reportLogLine(reporter, message, {
              ...this.bindings(),
              ...(fields as Record<string, unknown>),
            });
          } catch {
            // Reporting must never stop the log line or the request.
          }
        }
        method.apply(this, args);
      },
    },
  };
}

/** A short client-sent label (app version, platform), or nothing: clients can send anything. */
const label = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[\w.+-]{1,32}$/.test(value) ? value : undefined;

/** Health checks run every minute from three regions: kept out of the logs unless they fail. */
const QUIET = new Set(['/healthz', '/readyz']);

export const requestLogPlugin = fp(async (app: FastifyInstance) => {
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'not_found';
    if (QUIET.has(route) && reply.statusCode < 500) return;
    req.log.info(
      {
        method: req.method,
        route,
        status: reply.statusCode,
        latencyMs: Math.round(reply.elapsedTime),
        userId: req.user?.id,
        platform: label(req.headers['x-app-platform']),
        appVersion: label(req.headers['x-app-version']),
        ip: req.ip,
      },
      'request completed',
    );
  });
});
