/**
 * Runs once when the server starts, and on every error while it renders or answers (Next.js
 * instrumentation): both go to Sentry when SENTRY_DSN is set (docs/runbooks/monitoring.md).
 */
import type { Instrumentation } from 'next';
import type { ErrorReporter } from '@flatrimony/error-reporting';

let reporter: ErrorReporter | undefined;

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const [{ startErrorReporting }, { webConfig }] = await Promise.all([
    import('@flatrimony/error-reporting'),
    import('./lib/server/config'),
  ]);
  const reports = webConfig().errorReports;
  reporter = startErrorReporting({
    service: 'admin',
    dsn: reports?.dsn,
    environment: reports?.environment ?? 'local',
    release: reports?.release,
  });
}

export const onRequestError: Instrumentation.onRequestError = (error, _request, context) => {
  // The route's pattern, never the address: addresses hold ids and link tokens.
  reporter?.error(error, { route: context.routePath, kind: context.routeType });
};
