import { BiodataScreen } from '../../../../../components/profile/Biodata';
import { MeProvider } from '../../../../../lib/client/me';
import { titled } from '../../../../../lib/metadata';
import { requireSession } from '../../../../../lib/server/require-session';
import '../../../../discover.css';
import '../../../../profile.css';

export const generateMetadata = titled('profile.editor.title');

/** The Flat Biodata editor (T2.11 on the website). Needs a session and a finished profile. */
export default async function BiodataPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <BiodataScreen />
    </MeProvider>
  );
}
