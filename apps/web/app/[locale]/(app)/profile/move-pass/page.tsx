import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { MovePassScreen } from '../../../../../components/MovePass';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../../lib/server/session';
import '../../../../discover.css';
import '../../../../chat.css';

export const generateMetadata = titled('movePass.title');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Move Pass (FR-PAY-01..04), or with `?listing=` a boost for that listing. Needs a session and a
 * finished profile.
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
  const { listing } = await searchParams;
  return (
    <MeProvider>
      <MovePassScreen
        listingId={typeof listing === 'string' && UUID.test(listing) ? listing : undefined}
      />
    </MeProvider>
  );
}
