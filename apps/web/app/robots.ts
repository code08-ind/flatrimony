import type { MetadataRoute } from 'next';
import { siteOrigin } from '../lib/server/site';

/** Search engines read the public pages of the live site only; staging stays out of search. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = await siteOrigin();
  return process.env.APP_ENV === 'production'
    ? { rules: { userAgent: '*', disallow: '/api/' }, sitemap: `${origin}/sitemap.xml` }
    : { rules: { userAgent: '*', disallow: '/' } };
}
