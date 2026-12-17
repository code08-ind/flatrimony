import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { NotificationsScreen } from '../../../../components/Notifications';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../lib/server/session';
import '../../../discover.css';
import '../../../chat.css';

export const generateMetadata = titled('inbox.title');

/** The notification centre (T5.7 on the website). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <NotificationsScreen />
    </MeProvider>
  );
}
