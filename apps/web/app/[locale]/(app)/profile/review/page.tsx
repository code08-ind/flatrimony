import { ReviewScreen } from '../../../../../components/ghar/Stay';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { requireSession } from '../../../../../lib/server/require-session';
import '../../../../discover.css';
import '../../../../chat.css';
import '../../../../settings.css';
import '../../../../ghar.css';

export const generateMetadata = titled('review.title');

/** Reviewing flatmates after a stay (FR-PASS-03, 04). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <ReviewScreen />
    </MeProvider>
  );
}
