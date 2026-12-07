import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { StaffShell } from '../../components/StaffShell';
import { REFRESH_COOKIE } from '../../lib/server/session';

/** Staff pages: without a session, sign in first. Whether it is staff is the API's answer. */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  if (!(await cookies()).get(REFRESH_COOKIE)) redirect('/sign-in');
  return <StaffShell>{children}</StaffShell>;
}
