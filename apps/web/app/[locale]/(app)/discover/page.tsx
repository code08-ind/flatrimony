import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { DiscoverScreen } from '../../../../components/discover/Discover';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../lib/server/session';
import '../../../discover.css';

export const generateMetadata = titled('tabs.discover');

/** Discover (T4.6 on the website; design W02). Needs a session and a finished profile. */
export default async function DiscoverPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <DiscoverScreen />
    </MeProvider>
  );
}
