import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ReferenceData } from '@flatrimony/shared';
import { isLocale, t, type Locale } from '@flatrimony/i18n';
import { Landing } from '../../components/landing/Landing';
import { siteOrigin } from '../../lib/server/site';
import { WEB_APP_VERSION, webConfig } from '../../lib/server/config';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const title = `${t(locale, 'app.name')} — ${t(locale, 'landing.titleStart')} ${t(locale, 'landing.titleEnd')}`;
  const description = `${t(locale, 'landing.lead')} ${t(locale, 'landing.notDating')}`;
  return {
    metadataBase: new URL(await siteOrigin()),
    title,
    description,
    alternates: { canonical: `/${locale}`, languages: { en: '/en', hi: '/hi' } },
    openGraph: {
      type: 'website',
      siteName: t(locale, 'app.name'),
      title,
      description,
      url: `/${locale}`,
      locale: locale === 'hi' ? 'hi_IN' : 'en_IN',
    },
    twitter: { card: 'summary', title, description },
  };
}

/** The areas for the waitlist form, from the API's reference data; none if it does not answer. */
async function areas(locale: Locale): Promise<{ slug: string; name: string; city: string }[]> {
  try {
    const res = await fetch(`${webConfig().apiUrl}/v1/reference`, {
      headers: {
        'accept-language': locale,
        'x-app-platform': 'web',
        'x-app-version': WEB_APP_VERSION,
      },
      // Short: the page should not wait on the API (the form then offers "somewhere else").
      signal: AbortSignal.timeout(1_000),
      next: { revalidate: 300 },
    });
    if (!res.ok) return [];
    const parsed = ReferenceData.safeParse(await res.json());
    return parsed.success
      ? parsed.data.areas.map((a) => ({ slug: a.slug, name: a.name, city: a.city }))
      : [];
  } catch {
    return [];
  }
}

// The landing page and waitlist (W01; T0.4).
export default async function Home({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <Landing locale={locale} areas={await areas(locale)} />;
}
