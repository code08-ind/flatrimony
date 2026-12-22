import { MemberView } from '../../../../components/Member';

export const metadata = { title: 'Member' };

export default async function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MemberView id={id} />;
}
