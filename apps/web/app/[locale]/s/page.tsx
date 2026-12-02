import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isLocale, t } from '@flatrimony/i18n';
import { SafetyShare } from '../../../components/SafetyShare';
import '../../ui.css';
import '../../safety.css';

/**
 * The page a trusted contact opens from the text (T5.6; FR-SAFE-02, 03; docs/06 §8.11). The link
 * is `/{locale}/s#{token}`: the token is the fragment, which browsers never send to a server, so
 * no request log holds it; the page reads it and asks the API in a POST body. No sign-in, no app;
 * not cached, indexed or sent as a referrer.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return {
    title: isLocale(locale)
      ? `${t(locale, 'safety.title')} · ${t(locale, 'app.name')}`
      : 'Flatrimony',
    referrer: 'no-referrer',
    robots: { index: false, follow: false },
  };
}

export default async function SafetySharePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SafetyShare locale={locale} />;
}
