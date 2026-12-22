import { LikesScreen } from '../../../../components/MovePass';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { requireSession } from '../../../../lib/server/require-session';
import '../../../discover.css';
import '../../../chat.css';

export const generateMetadata = titled('rishtas.likes.title');

/** Who liked you (Move Pass; FR-PAY-01). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <LikesScreen />
    </MeProvider>
  );
}
