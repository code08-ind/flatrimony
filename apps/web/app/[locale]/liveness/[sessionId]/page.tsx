import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isLocale, t } from '@flatrimony/i18n';
import { LivenessCheck } from '../../../../components/LivenessCheck';
import { livenessConfig } from '../../../../lib/server/liveness';
import '../../../ui.css';

/**
 * The selfie check page (T16.3, FR-VER-04): AWS Rekognition Face Liveness runs here, in the
 * browser, for the session the API created. The link is `/{locale}/liveness/{sessionId}`: the
 * session id is all it carries (no personal data), it is useless without the camera in front of it,
 * and the page is not cached, indexed or sent as a referrer. No sign-in: the Android app opens it
 * in the phone's browser. The result is decided by the API, never by this page.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return {
    title: isLocale(locale)
      ? `${t(locale, 'liveness.title')} · ${t(locale, 'app.name')}`
      : 'Flatrimony',
    referrer: 'no-referrer',
    robots: { index: false, follow: false },
  };
}

export default async function LivenessPage({
  params,
}: {
  params: Promise<{ locale: string; sessionId: string }>;
}) {
  const { locale, sessionId } = await params;
  if (!isLocale(locale) || !/^[A-Za-z0-9-]{8,100}$/.test(sessionId)) notFound();
  return <LivenessCheck locale={locale} sessionId={sessionId} config={livenessConfig()} />;
}
