'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { badgeText } from '@flatrimony/client';
import { isComplete } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { Me } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { useMe } from '../../lib/client/me';
import { SafetyProvider } from '../../lib/client/safety';
import { SafetyFrame } from '../safety/Safety';
import '../../app/safety.css';
import { fetchUnread } from '../../lib/client/notifications';
import { refreshStay, refreshStayIfStale, useCurrentStay } from '../../lib/client/stay';
import { SessionEnded } from '../SessionEnded';
import { Button, Notice } from '../ui';

/**
 * The signed-in member's pages on the website (the Android app's tabs, docs/06 §8): a session and
 * a finished profile are needed (unfinished profiles go to onboarding), with the main navigation
 * on top. The page gets the member's profile.
 */
export function MemberShell({
  children,
  wide = false,
}: {
  children: (me: Me) => ReactNode;
  wide?: boolean;
}) {
  const { status, me, refresh } = useMe();
  const router = useRouter();
  const { t, locale } = useT();
  const target = status === 'ready' && !isComplete(me) ? `/${locale}/onboarding` : null;
  useEffect(() => {
    if (target) router.replace(target);
  }, [target, router]);

  if (status === 'signed_out') return <SessionEnded />;
  let body: ReactNode;
  if (status === 'error' && !me)
    body = (
      <div className="stack">
        <Notice tone="error">{t('common.profileLoadFailed')}</Notice>
        <Button variant="secondary" onClick={() => void refresh()}>
          {t('common.retry')}
        </Button>
      </div>
    );
  else if (target || !me)
    body = (
      <p className="muted" role="status">
        {t('state.loading')}
      </p>
    );
  else body = children(me);

  return (
    <UnreadProvider signedIn={!!me}>
      <SafetyProvider signedIn={!!me}>
        {me ? (
          <SignedInNav haveRoom={me.intent === 'have_room'} locale={locale} t={t} />
        ) : (
          <MemberNav haveRoom={false} ghar={false} locale={locale} t={t} />
        )}
        <SafetyFrame>
          <main className={wide ? 'member member-wide' : 'member'}>{body}</main>
        </SafetyFrame>
      </SafetyProvider>
    </UnreadProvider>
  );
}

/** Unread notifications, for the top bar's badge (checked every minute while the tab is visible). */
const UnreadContext = createContext<{ count: number; set: (n: number) => void }>({
  count: 0,
  set: () => undefined,
});
export const useUnread = () => useContext(UnreadContext);

const UNREAD_POLL_MS = 60_000;

function UnreadProvider({ signedIn, children }: { signedIn: boolean; children: ReactNode }) {
  const [count, setCount] = useState(0);
  const check = useCallback(async () => {
    const r = await fetchUnread();
    if (r.ok) setCount(r.data.count);
  }, []);
  useEffect(() => {
    if (!signedIn) return;
    void check();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void check();
    }, UNREAD_POLL_MS);
    return () => clearInterval(timer);
  }, [signedIn, check]);
  const value = useMemo(() => ({ count, set: setCount }), [count]);
  return <UnreadContext.Provider value={value}>{children}</UnreadContext.Provider>;
}

/** The navigation once the profile is in: Ghar shows while the member lives in an active stay. */
function SignedInNav(props: {
  haveRoom: boolean;
  locale: 'en' | 'hi';
  t: (key: MessageKey, values?: Record<string, string | number>) => string;
}) {
  const stay = useCurrentStay();
  // A flatmate starting, confirming or ending the stay sends a notification: a new one re-reads
  // the stay, and so does coming back to the tab after a while, so the Ghar link follows.
  const { count } = useUnread();
  const seen = useRef(count);
  const counted = useRef(false);
  useEffect(() => {
    // The first count after the page opens is not news: the usual once-a-minute rule applies.
    if (count > seen.current) {
      if (counted.current) void refreshStay();
      else refreshStayIfStale();
    }
    if (count !== seen.current) counted.current = true;
    seen.current = count;
  }, [count]);
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') refreshStayIfStale();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  return <MemberNav {...props} ghar={stay?.status === 'active'} />;
}

function MemberNav({
  haveRoom,
  ghar,
  locale,
  t,
}: {
  haveRoom: boolean;
  ghar: boolean;
  locale: 'en' | 'hi';
  t: (key: MessageKey, values?: Record<string, string | number>) => string;
}) {
  const path = usePathname();
  const links: { href: string; label: MessageKey; testId: string }[] = [
    { href: `/${locale}/discover`, label: 'tabs.discover', testId: 'nav-discover' },
    { href: `/${locale}/rishtas`, label: 'tabs.rishtas', testId: 'nav-rishtas' },
    ...(haveRoom
      ? [{ href: `/${locale}/my-flat`, label: 'tabs.myFlat' as MessageKey, testId: 'nav-my-flat' }]
      : []),
    ...(ghar
      ? [{ href: `/${locale}/ghar`, label: 'tabs.ghar' as MessageKey, testId: 'nav-ghar' }]
      : []),
    { href: `/${locale}/notifications`, label: 'inbox.title', testId: 'nav-notifications' },
    { href: `/${locale}/home`, label: 'tabs.profile', testId: 'nav-profile' },
  ];
  const unread = useUnread().count;
  return (
    <header className="member-bar">
      <Link className="member-brand" href={`/${locale}/discover`}>
        {t('app.name')}
      </Link>
      <nav aria-label={t('web.member.navLabel')}>
        <ul>
          {links.map((l) => {
            const current =
              path === l.href ||
              path.startsWith(`${l.href}/`) ||
              (l.testId === 'nav-rishtas' && path.startsWith(`/${locale}/chat/`)) ||
              (l.testId === 'nav-profile' &&
                (path.startsWith(`/${locale}/profile/`) || path === `/${locale}/verify`));
            return (
              <li key={l.href}>
                <Link
                  href={l.href}
                  aria-current={current ? 'page' : undefined}
                  data-testid={l.testId}
                >
                  {l.testId === 'nav-notifications' ? (
                    <>
                      {/* A bell on phones, where six names do not fit; the word stays for readers. */}
                      <svg className="nav-bell" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10Zm4 9.5a2.2 2.2 0 0 0 4 0" />
                      </svg>
                      <span className="nav-word">{t(l.label)}</span>
                    </>
                  ) : (
                    t(l.label)
                  )}
                  {l.testId === 'nav-notifications' && unread > 0 ? (
                    <span className="nav-badge" data-testid="nav-unread">
                      <span aria-hidden="true">{badgeText(unread)}</span>
                      <span className="visually-hidden">
                        {' '}
                        ({t('inbox.unread', { count: unread })})
                      </span>
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </header>
  );
}
