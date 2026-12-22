/**
 * Crash and error reports to Sentry (docs/03 §13; docs/runbooks/monitoring.md). Without
 * EXPO_PUBLIC_SENTRY_DSN nothing starts and nothing is sent.
 *
 * JavaScript errors are rebuilt from an allow-list first (`cleanErrorEvent`). Crashes of the Android
 * code itself are sent by Sentry's Android SDK on the next launch and never pass through here, so
 * everything that could hold what is on the screen is off: screenshots, the view tree, replays,
 * console lines, touches and failed requests. No tracing. The privacy policy covers this: crash
 * reports hold no messages, numbers or addresses.
 */
import * as Sentry from '@sentry/react-native';
import { cleanErrorEvent } from '@flatrimony/shared';
import { config } from './config';

const enabled = config.sentryDsn !== '';

if (enabled)
  Sentry.init({
    dsn: config.sentryDsn,
    environment: config.appEnv,
    sendDefaultPii: false,
    // Crash-free sessions, for the crash alert (docs/03 §13.3).
    enableAutoSessionTracking: true,
    attachScreenshot: false,
    attachViewHierarchy: false,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    enableAutoPerformanceTracing: false,
    enableCaptureFailedRequests: false,
    enableUserInteractionTracing: false,
    enableNativeNagger: false,
    sendClientReports: false,
    maxBreadcrumbs: 30,
    beforeBreadcrumb: (crumb) =>
      /^(ui|console|touch)/.test(crumb.category ?? '') ? null : { ...crumb, message: undefined },
    beforeSend: (event) => cleanErrorEvent(event),
  });

/** An error a screen's error boundary caught. */
export function reportCrash(error: unknown): void {
  if (enabled) Sentry.captureException(error);
}
