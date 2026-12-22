import { Home } from '../../../../components/Home';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { requireSession } from '../../../../lib/server/require-session';
import '../../../discover.css';
import '../../../chat.css';

export const generateMetadata = titled('tabs.profile');

/** The member's account page (sign-out, My Flat). */
export default async function HomePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <Home />
    </MeProvider>
  );
}
