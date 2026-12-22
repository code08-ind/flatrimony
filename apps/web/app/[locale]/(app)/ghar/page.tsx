import { GharScreen } from '../../../../components/ghar/Ghar';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { requireSession } from '../../../../lib/server/require-session';
import '../../../discover.css';
import '../../../chat.css';
import '../../../settings.css';
import '../../../ghar.css';

export const generateMetadata = titled('ghar.title');

/** Ghar (docs/06 §8.14): the shared home while the member lives in a stay. Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <GharScreen />
    </MeProvider>
  );
}
