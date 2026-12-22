'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { formatDate } from '@flatrimony/i18n';
import type { Me } from '@flatrimony/shared';
import { useT } from '../lib/client/app-context';
import { signOut } from '../lib/client/auth';
import { ConfirmDialog } from './listing/pieces';
import { MemberShell } from './member/MemberShell';
import { Button, Notice } from './ui';

/**
 * The member's account page on the website: who is signed in, My Flat for members with a room
 * (T3.9b), and signing out of this browser or of every device (FR-AUTH-04). Editing the profile
 * is in the Android app until the website has it.
 */
export function Home() {
  return <MemberShell>{(me) => <Account me={me} />}</MemberShell>;
}

function Account({ me }: { me: Me }) {
  const router = useRouter();
  const { t, locale } = useT();
  const [leaving, setLeaving] = useState<'local' | 'global' | null>(null);
  const [leaveFailed, setLeaveFailed] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);

  const leave = async (scope: 'local' | 'global') => {
    setConfirmAll(false);
    setLeaving(scope);
    setLeaveFailed(false);
    if (await signOut(scope)) return router.replace(`/${locale}`);
    setLeaving(null);
    setLeaveFailed(true);
  };

  return (
    <>
      <header className="step-header">
        <p className="overline">{t('tabs.profile')}</p>
        <h1>{me.displayName}</h1>
      </header>
      <Link
        className="btn btn-primary"
        href={`/${locale}/profile/biodata`}
        data-testid="account-biodata"
      >
        {t('profile.editor.title')}
      </Link>
      <section className="panel" aria-labelledby="verify-row">
        <h2 id="verify-row" className="h3">
          {t('verification.gate.overline')}
        </h2>
        {me.isIdentityVerified ? (
          <p data-testid="account-verified">{t('verification.verified.tag')}</p>
        ) : (
          <>
            <p className="muted">{t('verification.gate.body')}</p>
            <Link
              className="btn btn-primary"
              href={`/${locale}/verify`}
              data-testid="account-verify"
            >
              {t('verification.start')}
            </Link>
          </>
        )}
      </section>
      {me.intent === 'have_room' ? (
        <Link className="btn btn-primary" href={`/${locale}/my-flat`} data-testid="home-my-flat">
          {t('listing.myFlat.overline')}
        </Link>
      ) : null}
      <ul className="rows" aria-label={t('tabs.profile')}>
        <li>
          <Link className="row" href={`/${locale}/profile/stay`} data-testid="account-stay">
            <span className="row-text">
              <strong>{t('stay.row')}</strong>
              <span className="muted small">{t('stay.rowSub')}</span>
            </span>
          </Link>
        </li>
        <li>
          <Link
            className="row"
            href={`/${locale}/profile/move-pass`}
            data-testid="account-move-pass"
          >
            <span className="row-text">
              <strong>{t('movePass.row')}</strong>
              <span className="muted small">
                {me.entitlements.movePass.active && me.entitlements.movePass.validUntil
                  ? t('movePass.activeUntil', {
                      date: formatDate(me.entitlements.movePass.validUntil, locale),
                    })
                  : t('movePass.rowSub')}
              </span>
            </span>
          </Link>
        </li>
        <li>
          <Link className="row" href={`/${locale}/profile/passport`} data-testid="account-passport">
            <span className="row-text">
              <strong>{t('passport.row')}</strong>
              <span className="muted small">{t('passport.rowSub')}</span>
            </span>
          </Link>
        </li>
        <li>
          <Link
            className="row"
            href={`/${locale}/profile/biodata-card`}
            data-testid="account-biodata-card"
          >
            <span className="row-text">
              <strong>{t('biodataCard.share')}</strong>
              <span className="muted small">{t('biodataCard.shareSub')}</span>
            </span>
          </Link>
        </li>
        <li>
          <Link className="row" href={`/${locale}/profile/safety`} data-testid="account-safety">
            <span className="row-text">
              <strong>{t('safety.contacts.title')}</strong>
              <span className="muted small">{t('safety.contacts.notice')}</span>
            </span>
          </Link>
        </li>
        <li>
          <Link className="row" href={`/${locale}/profile/privacy`} data-testid="account-privacy">
            <span className="row-text">
              <strong>{t('privacy.row')}</strong>
              <span className="muted small">{t('privacy.rowSub')}</span>
            </span>
          </Link>
        </li>
        <li>
          <Link className="row" href={`/${locale}/profile/blocked`} data-testid="account-blocked">
            <span className="row-text">
              <strong>{t('moderation.blocked.title')}</strong>
            </span>
          </Link>
        </li>
        <li>
          <Link className="row" href={`/${locale}/profile/reports`} data-testid="account-reports">
            <span className="row-text">
              <strong>{t('moderation.reports.title')}</strong>
              <span className="muted small">{t('moderation.reports.sub')}</span>
            </span>
          </Link>
        </li>
      </ul>
      <nav className="help-links" aria-label={t('landing.footer.legal')}>
        {(['grievance', 'community-standards', 'privacy', 'terms', 'refund-policy'] as const).map(
          (p) => (
            <Link key={p} href={`/${locale}/${p}`}>
              {t(`web.legalPage.titles.${p}`)}
            </Link>
          ),
        )}
      </nav>
      <div className="stack">
        {leaveFailed ? <Notice tone="error">{t('signOut.error')}</Notice> : null}
        <Button
          variant="secondary"
          busy={leaving === 'local'}
          disabled={!!leaving}
          onClick={() => void leave('local')}
        >
          {leaving === 'local' ? t('web.signingOut') : t('web.signOut')}
        </Button>
        <Button
          variant="secondary"
          busy={leaving === 'global'}
          disabled={!!leaving}
          onClick={() => setConfirmAll(true)}
          testId="sign-out-all"
        >
          {leaving === 'global' ? t('signOut.busy') : t('signOut.allDevices')}
        </Button>
        <ConfirmDialog
          open={confirmAll}
          title={t('signOut.allConfirmTitle')}
          body={t('signOut.allConfirmBody')}
          confirmLabel={t('signOut.allConfirm')}
          cancelLabel={t('common.cancel')}
          onConfirm={() => void leave('global')}
          onCancel={() => setConfirmAll(false)}
        />
      </div>
    </>
  );
}
