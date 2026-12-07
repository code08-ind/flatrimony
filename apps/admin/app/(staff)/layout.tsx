import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { StaffShell } from '../../components/StaffShell';
import { webConfig } from '../../lib/server/config';
import { cookieNames } from '../../lib/server/session';

/** Staff pages: without a session, sign in first. Whether it is staff is the API's answer. */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  if (!(await cookies()).get(cookieNames(webConfig()).refresh)) redirect('/sign-in');
  return <StaffShell>{children}</StaffShell>;
}
