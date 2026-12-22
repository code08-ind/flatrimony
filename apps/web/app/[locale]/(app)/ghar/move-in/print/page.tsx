import { MoveInPrintScreen } from '../../../../../../components/ghar/MoveInPrint';
import { MeProvider } from '../../../../../../lib/client/me';
import { titled } from '../../../../../../lib/metadata';
import { requireSession } from '../../../../../../lib/server/require-session';
import '../../../../../discover.css';
import '../../../../../chat.css';
import '../../../../../settings.css';
import '../../../../../ghar.css';

export const generateMetadata = titled('moveIn.title');

/** The move-in log, printable as a PDF (FR-MOVE-04). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <MoveInPrintScreen />
    </MeProvider>
  );
}
