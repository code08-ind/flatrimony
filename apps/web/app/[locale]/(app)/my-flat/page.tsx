import { MyFlatScreen } from '../../../../components/listing/MyFlat';
import { MeProvider } from '../../../../lib/client/me';
import { titled } from '../../../../lib/metadata';
import { requireSession } from '../../../../lib/server/require-session';
import '../../../discover.css';
import '../../../listing.css';

export const generateMetadata = titled('listing.myFlat.overline');

/** My Flat (T3.9b): the owner's listings. Needs a session and a finished profile. */
export default async function MyFlatPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <MyFlatScreen />
    </MeProvider>
  );
}
