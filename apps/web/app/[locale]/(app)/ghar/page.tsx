import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { GharScreen } from '../../../../components/ghar/Ghar';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../lib/server/session';
import '../../../discover.css';
import '../../../chat.css';
import '../../../settings.css';
import '../../../ghar.css';

export const generateMetadata = titled('ghar.title');

/** Ghar (docs/06 §8.14): the shared home while the member lives in a stay. Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <GharScreen />
    </MeProvider>
  );
}
