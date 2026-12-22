'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { adminApi } from '../lib/client/api';
import { signOut, toSignIn } from '../lib/client/auth';
import { StaffProvider, type StaffRole } from './context';

const NAV: { href: string; label: string; admin?: boolean }[] = [
  { href: '/', label: 'Dashboard' },
  { href: '/reports', label: 'Reports' },
  { href: '/photos', label: 'Photos' },
  { href: '/listings', label: 'Listings' },
  { href: '/brokers', label: 'Broker risk' },
  { href: '/appeals', label: 'Appeals' },
  { href: '/verifications', label: 'Verifications' },
  { href: '/members', label: 'Find a member', admin: true },
  { href: '/config', label: 'Settings', admin: true },
  { href: '/audit', label: 'Audit log', admin: true },
];

type State =
  | { kind: 'loading' }
  | { kind: 'staff'; userId: string; role: StaffRole }
  | { kind: 'not_staff' }
  | { kind: 'error' };

/** Who is signed in, the navigation, and sign-out. Staff only: anyone else is told so. */
export function StaffShell({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const router = useRouter();
  const path = usePathname();

  useEffect(() => {
    let live = true;
    adminApi<{ userId: string; role: StaffRole }>('/me')
      .then((r) => {
        if (!live) return;
        if (r.status === 200) setState({ kind: 'staff', ...r.body });
        else if (r.status === 401) toSignIn();
        else if (r.status === 404) setState({ kind: 'not_staff' });
        else setState({ kind: 'error' });
      })
      .catch(() => {
        if (live) setState({ kind: 'error' });
      });
    return () => {
      live = false;
    };
  }, [router]);

  const out = async () => {
    await signOut();
    router.replace('/sign-in');
  };

  if (state.kind === 'loading') return <main className="shell muted">Loading…</main>;
  if (state.kind === 'error')
    return (
      <main className="shell">
        <p role="alert" className="error">
          The admin API did not answer. Reload the page to try again.
        </p>
      </main>
    );
  if (state.kind === 'not_staff')
    return (
      <main className="shell">
        <h1>No staff access</h1>
        <p className="muted">This account is not a moderator or an admin.</p>
        <button type="button" className="secondary" onClick={() => void out()}>
          Sign out
        </button>
      </main>
    );
  return (
    <StaffProvider staff={{ userId: state.userId, role: state.role }}>
      <div className="frame">
        <nav className="sidebar" aria-label="Admin">
          <p className="wordmark">Flatrimony Admin</p>
          <ul>
            {NAV.filter((n) => !n.admin || state.role === 'admin').map((n) => {
              const active =
                n.href === '/' ? path === '/' : path === n.href || path.startsWith(`${n.href}/`);
              return (
                <li key={n.href}>
                  <Link href={n.href} aria-current={active ? 'page' : undefined}>
                    {n.label}
                  </Link>
                </li>
              );
            })}
          </ul>
          <div className="account">
            <div className="account-who">
              <span className="account-avatar" aria-hidden="true">
                {state.role === 'admin' ? 'A' : 'M'}
              </span>
              <span className="account-text">
                <span className="small muted">Signed in as</span>
                <span className="account-role">
                  {state.role === 'admin' ? 'Admin' : 'Moderator'}
                </span>
              </span>
            </div>
            <button
              type="button"
              className="sign-out"
              onClick={() => void out()}
              data-testid="sign-out"
            >
              <svg
                aria-hidden="true"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <path d="M16 17l5-5-5-5" />
                <path d="M21 12H9" />
              </svg>
              Sign out
            </button>
          </div>
        </nav>
        <main className="content">{children}</main>
      </div>
    </StaffProvider>
  );
}
