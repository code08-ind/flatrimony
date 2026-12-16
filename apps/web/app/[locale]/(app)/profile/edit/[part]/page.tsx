import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { EditScreen } from '../../../../../../components/profile/Editors';
import { PARTS, type Part } from '../../../../../../lib/profile-parts';
import { MeProvider } from '../../../../../../lib/client/me';
import { titled } from '../../../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../../../lib/server/session';
import '../../../../../discover.css';
import '../../../../../chat.css';
import '../../../../../profile.css';

export const generateMetadata = titled('profile.editor.title');

/** One part of the Flat Biodata (basics, budget, anchor, areas, habits, scenarios, photos). */
export default async function EditPage({
  params,
}: {
  params: Promise<{ locale: string; part: string }>;
}) {
  const { locale, part } = await params;
  if (!(PARTS as readonly string[]).includes(part)) notFound();
  if (!(await cookies()).has(REFRESH_COOKIE)) redirect(`/${locale}/sign-in`);
  return (
    <MeProvider>
      <EditScreen part={part as Part} />
    </MeProvider>
  );
}
