import { headers } from 'next/headers';

/** This site's address as the visitor sees it (Cloud Run passes the domain on in `host`). */
export async function siteOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get('host') ?? 'localhost:3000';
  const protocol = h.get('x-forwarded-proto')?.split(',')[0]?.trim() ?? 'http';
  return `${protocol === 'https' ? 'https' : 'http'}://${host}`;
}
