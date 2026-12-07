import { MemberView } from '../../../../components/Member';

export default async function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MemberView id={id} />;
}
