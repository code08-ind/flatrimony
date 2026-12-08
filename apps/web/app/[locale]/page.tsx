import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ReferenceData } from '@flatrimony/shared';
import { isLocale, t, type Locale } from '@flatrimony/i18n';
import { Landing } from '../../components/landing/Landing';
import { WEB_APP_VERSION, webConfig } from '../../lib/server/config';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  return {
    title: `${t(locale, 'app.name')} — ${t(locale, 'landing.titleStart')} ${t(locale, 'landing.titleEnd')}`,
    description: t(locale, 'landing.lead'),
    alternates: { languages: { en: '/en', hi: '/hi' } },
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
