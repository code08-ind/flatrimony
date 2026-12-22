import type { MetadataRoute } from 'next';
import { siteOrigin } from '../lib/server/site';

const PAGES = [
  '',
  '/tenancy-guidelines',
  '/privacy',
  '/terms',
  '/community-standards',
  '/refund-policy',
  '/grievance',
  '/delete-account',
];

/** The public pages, in both languages. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = await siteOrigin();
  return PAGES.flatMap((page) =>
    (['en', 'hi'] as const).map((locale) => ({
      url: `${origin}/${locale}${page}`,
      alternates: { languages: { en: `${origin}/en${page}`, hi: `${origin}/hi${page}` } },
    })),
  );
}
