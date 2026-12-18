import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { StayScreen } from '../../../../../components/ghar/Stay';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../../lib/server/session';
import '../../../../discover.css';
import '../../../../chat.css';
import '../../../../settings.css';
import '../../../../ghar.css';

export const generateMetadata = titled('stay.title');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Your stay (FR-PASS-02). `?match=` (a Rishta pakka chat's id, never a name) offers starting the
 * stay with that flatmate. Needs a session and a finished profile.
 */
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale } = await params;
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  const { match } = await searchParams;
  return (
    <MeProvider>
      <StayScreen matchId={typeof match === 'string' && UUID.test(match) ? match : undefined} />
    </MeProvider>
  );
}
