import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { VerifyScreen } from '../../../../components/Verify';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../lib/server/session';
import '../../../discover.css';

export const generateMetadata = titled('verification.gate.overline');

/** DigiLocker verification (FR-VER-01 on the website). Needs a session and a finished profile. */
export default async function VerifyPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <VerifyScreen />
    </MeProvider>
  );
}
