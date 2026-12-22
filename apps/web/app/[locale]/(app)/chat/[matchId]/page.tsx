import { ChatScreen } from '../../../../../components/chat/Chat';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { requireSession } from '../../../../../lib/server/require-session';
import '../../../../discover.css';
import '../../../../chat.css';

export const generateMetadata = titled('tabs.rishtas');

/** One chat (T5.3 on the website). Needs a session and a finished profile. */
export default async function ChatPage({
  params,
}: {
  params: Promise<{ locale: string; matchId: string }>;
}) {
  const { locale, matchId } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <ChatScreen matchId={matchId} />
    </MeProvider>
  );
}
