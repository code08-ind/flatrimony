import { NotificationSettingsScreen } from '../../../../../components/Notifications';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { requireSession } from '../../../../../lib/server/require-session';
import '../../../../discover.css';
import '../../../../chat.css';

export const generateMetadata = titled('notificationSettings.title');

/** Notification settings (FR-NOTIF-03 on the website). Needs a session and a finished profile. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <NotificationSettingsScreen />
    </MeProvider>
  );
}
