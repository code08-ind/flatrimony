import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SignIn } from '../../../../components/SignIn';
import { returnTo } from '../../../../lib/return-to';
import { titled } from '../../../../lib/metadata';
import { REFRESH_COOKIE } from '../../../../lib/server/session';

export const generateMetadata = titled('auth.email.title');

/** Sign-in by Google or an emailed code. Then, or if already signed in: the page they came
 * for (`?next=`), else onboarding (which sends finished members home, as member pages send
 * unfinished ones there). */
export default async function SignInPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale } = await params;
  const { next } = await searchParams;
  const after = returnTo(typeof next === 'string' ? next : null) ?? `/${locale}/onboarding`;
  if ((await cookies()).has(REFRESH_COOKIE)) redirect(after);
  return <SignIn after={after} />;
}
