import type { Metadata } from 'next';
import { DeleteAccount } from '../../../../components/DeleteAccount';
import { titled } from '../../../../lib/metadata';

const title = titled('web.deleteAccount.title');

/**
 * Account deletion on the web (FR-PRIV-02): the URL given to Google Play for its data deletion
 * requirement (docs/launch/play-store.md). Not indexed; no referrer.
 */
export async function generateMetadata(args: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  return { ...(await title(args)), referrer: 'no-referrer', robots: { index: false } };
}

export default function DeleteAccountPage() {
  return <DeleteAccount />;
}
