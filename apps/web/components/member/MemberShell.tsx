'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { isComplete } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { Me } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { useMe } from '../../lib/client/me';
import { useCurrentStay } from '../../lib/client/stay';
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
    <>
      {me ? (
        <SignedInNav haveRoom={me.intent === 'have_room'} locale={locale} t={t} />
      ) : (
        <MemberNav haveRoom={false} ghar={false} locale={locale} t={t} />
      )}
      <main className={wide ? 'member member-wide' : 'member'}>{body}</main>
    </>
  );
}

/** The navigation once the profile is in: Ghar shows while the member lives in an active stay. */
function SignedInNav(props: {
  haveRoom: boolean;
  locale: 'en' | 'hi';
  t: (key: MessageKey) => string;
}) {
  const stay = useCurrentStay();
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
  t: (key: MessageKey) => string;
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
    { href: `/${locale}/home`, label: 'tabs.profile', testId: 'nav-profile' },
  ];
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
                  {t(l.label)}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </header>
  );
}
