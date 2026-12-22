import { DiscoverScreen } from '../../../../components/discover/Discover';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { requireSession } from '../../../../lib/server/require-session';
import '../../../discover.css';

export const generateMetadata = titled('tabs.discover');

/** Discover (T4.6 on the website; design W02). Needs a session and a finished profile. */
export default async function DiscoverPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <DiscoverScreen />
    </MeProvider>
  );
}
