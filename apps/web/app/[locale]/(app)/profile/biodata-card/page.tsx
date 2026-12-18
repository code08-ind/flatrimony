import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { BiodataCardScreen } from '../../../../../components/Passport';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../../lib/server/session';
import '../../../../discover.css';
import '../../../../chat.css';
import '../../../../settings.css';

export const generateMetadata = titled('biodataCard.previewTitle');

/** The shareable Flat Biodata card (FR-BIO-10). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <BiodataCardScreen />
    </MeProvider>
  );
}
