import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { RishtasScreen } from '../../../../components/chat/Rishtas';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../lib/server/session';
import '../../../discover.css';
import '../../../chat.css';

export const generateMetadata = titled('tabs.rishtas');

/** Rishtas (T5.3 on the website). Needs a session and a finished profile. */
export default async function RishtasPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <RishtasScreen />
    </MeProvider>
  );
}
