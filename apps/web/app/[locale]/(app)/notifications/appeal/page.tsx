import { AppealScreen } from '../../../../../components/Notifications';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { requireSession } from '../../../../../lib/server/require-session';
import '../../../../discover.css';
import '../../../../chat.css';

export const generateMetadata = titled('appeal.title');

/** Appealing a decision on the account (PRD §9.4 on the website). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <AppealScreen />
    </MeProvider>
  );
}
