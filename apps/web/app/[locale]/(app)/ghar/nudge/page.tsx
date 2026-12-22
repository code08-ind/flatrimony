import { NudgeScreen } from '../../../../../components/ghar/Nudge';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { requireSession } from '../../../../../lib/server/require-session';
import '../../../../discover.css';
import '../../../../chat.css';
import '../../../../settings.css';
import '../../../../ghar.css';

export const generateMetadata = titled('nudges.title');

/** Anonymous nudges (FR-HOME-03). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <NudgeScreen />
    </MeProvider>
  );
}
