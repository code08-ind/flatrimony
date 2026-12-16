import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { HouseRulesScreen } from '../../../../../../components/chat/HouseRules';
import { MeProvider } from '../../../../../../lib/client/me';
import { titled } from '../../../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../../../lib/server/session';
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
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <HouseRulesScreen matchId={matchId} />
    </MeProvider>
  );
}
