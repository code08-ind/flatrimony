/**
 * Error reports from the websites' pages (docs/03 §13), as the servers' (index.ts): errors only, rebuilt
 * from an allow-list, sent to our own server (tunnel.ts). Sentry's code is downloaded only when a
 * DSN is set, after the page has loaded.
 */
import type * as SentryBrowser from '@sentry/browser';
import { cleanErrorEvent } from '@flatrimony/shared';
import { perMinute } from './per-minute.js';

export interface BrowserReporting {
  dsn: string;
  environment: string;
  release?: string;
}

type Sentry = typeof SentryBrowser;
let started: Promise<Sentry> | null = null;

export const TUNNEL_PATH = '/api/error-reports';

export function startBrowserReports(
  service: 'web' | 'admin',
  options: BrowserReporting | undefined,
  load: () => Promise<Sentry> = () => import('@sentry/browser'),
): void {
  if (!options || started) return;
  const allowed = perMinute(10);
  started = load().then((sentry) => {
    sentry.init({
      ...options,
      tunnel: TUNNEL_PATH,
      initialScope: { tags: { service: `${service}-browser` } },
      sendClientReports: false,
      defaultIntegrations: false,
      integrations: [
        sentry.functionToStringIntegration(),
        sentry.globalHandlersIntegration(),
        sentry.linkedErrorsIntegration(),
        sentry.dedupeIntegration(),
        sentry.httpContextIntegration(),
      ],
      beforeSend: (event) => (allowed() ? cleanErrorEvent(event) : null),
    });
    return sentry;
  });
  // Blocked or offline: the page works without reports, and may try again later.
  started.catch(() => {
    started = null;
  });
}

/**
 * An error an error page caught (React does not pass those to the window). One with a `digest`
 * happened on our server, which has already reported it, with its real message.
 */
export function reportBrowserError(error: unknown): void {
  if (typeof (error as { digest?: unknown } | null)?.digest === 'string') return;
  started?.then((sentry) => sentry.captureException(error)).catch(() => undefined);
}
