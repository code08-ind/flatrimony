import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { MoveInPrintScreen } from '../../../../../../components/ghar/MoveInPrint';
import { MeProvider } from '../../../../../../lib/client/me';
import { titled } from '../../../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../../../lib/server/session';
import '../../../../../discover.css';
import '../../../../../chat.css';
import '../../../../../settings.css';
import '../../../../../ghar.css';

export const generateMetadata = titled('moveIn.title');

/** The move-in log, printable as a PDF (FR-MOVE-04). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <MoveInPrintScreen />
    </MeProvider>
  );
}
