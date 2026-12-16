import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ProfileScreen } from '../../../../../components/discover/ProfileView';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../../lib/server/session';
import '../../../../discover.css';

export const generateMetadata = titled('discover.detail.rishta');

/** A member's profile and room (FR-DISC-05; design W03). Needs a session and a finished profile. */
export default async function ProfilePage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <ProfileScreen userId={id} />
    </MeProvider>
  );
}
