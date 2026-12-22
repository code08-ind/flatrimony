import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { signInPath } from '../return-to';
import { REFRESH_COOKIE } from './session';

/** The page asked for (set by proxy.ts), so that signing in can lead back to it. */
export const PAGE_HEADER = 'x-page';

/** A page for signed-in members: anyone else goes to sign-in, and back here afterwards. */
export async function requireSession(locale: string): Promise<void> {
  if ((await cookies()).has(REFRESH_COOKIE)) return;
  redirect(signInPath(locale, (await headers()).get(PAGE_HEADER)));
}
