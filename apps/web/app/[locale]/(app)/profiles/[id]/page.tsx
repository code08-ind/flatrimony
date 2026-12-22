import { ProfileScreen } from '../../../../../components/discover/ProfileView';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { requireSession } from '../../../../../lib/server/require-session';
import '../../../../discover.css';

export const generateMetadata = titled('discover.detail.rishta');

/** A member's profile and room (FR-DISC-05; design W03). Needs a session and a finished profile. */
export default async function ProfilePage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <ProfileScreen userId={id} />
    </MeProvider>
  );
}
