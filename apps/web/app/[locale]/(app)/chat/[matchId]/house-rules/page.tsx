import { HouseRulesScreen } from '../../../../../../components/chat/HouseRules';
import { MeProvider } from '../../../../../../lib/client/me';
import { titled } from '../../../../../../lib/metadata';
import { requireSession } from '../../../../../../lib/server/require-session';
import '../../../../../discover.css';
import '../../../../../chat.css';

export const generateMetadata = titled('houseRules.title');

/** The house-rules quiz of a match (FR-CHAT-09 on the website). */
export default async function HouseRulesPage({
  params,
}: {
  params: Promise<{ locale: string; matchId: string }>;
}) {
  const { locale, matchId } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <HouseRulesScreen matchId={matchId} />
    </MeProvider>
  );
}
