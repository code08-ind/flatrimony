'use client';

import '../../app/chat.css';
import { useState } from 'react';
import { useT } from '../../lib/client/app-context';
import { blockMember } from '../../lib/client/chat';
import { ReportDialog, type ReportTarget } from '../chat/ChatActions';
import { ConfirmDialog } from '../listing/pieces';
import { Notice } from '../ui';

/** "More options" on a member's profile (docs/06 §14.4): report them or their room, or block. */
export function MemberMenu({
  userId,
  name,
  listingId,
  onBlocked,
}: {
  userId: string;
  name: string;
  listingId?: string | undefined;
  onBlocked: () => void;
}) {
  const { t } = useT();
  const [menu, setMenu] = useState(false);
  const [report, setReport] = useState<ReportTarget | null>(null);
  const [blocking, setBlocking] = useState(false);
  const [error, setError] = useState(false);
  const item = (label: string, testId: string, act: () => void) => (
    <li>
      <button
        type="button"
        data-testid={testId}
        onClick={() => {
          setMenu(false);
          act();
        }}
      >
        {label}
      </button>
    </li>
  );
  return (
    <div className="chat-more">
      <button
        type="button"
        className="icon-button"
        aria-label={t('moderation.menu', { name })}
        aria-expanded={menu}
        onClick={() => {
          setError(false);
          setMenu((m) => !m);
        }}
        data-testid="profile-more"
      >
        <span aria-hidden="true">⋮</span>
      </button>
      {menu ? (
        <ul className="menu">
          {item(t('moderation.report', { name }), 'profile-report', () =>
            setReport({ type: 'user', id: userId }),
          )}
          {listingId
            ? item(t('moderation.reportRoom'), 'profile-report-room', () =>
                setReport({ type: 'listing', id: listingId }),
              )
            : null}
          {item(t('moderation.block', { name }), 'profile-block', () => setBlocking(true))}
        </ul>
      ) : null}
      {error ? <Notice tone="error">{t('moderation.error')}</Notice> : null}
      <ConfirmDialog
        open={blocking}
        title={t('moderation.blockTitle', { name })}
        body={t('moderation.blockBody', { name })}
        confirmLabel={t('moderation.blockConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          setBlocking(false);
          void blockMember(userId).then((done) => (done ? onBlocked() : setError(true)));
        }}
        onCancel={() => setBlocking(false)}
      />
      <ReportDialog
        open={report !== null}
        name={name}
        otherId={userId}
        {...(report ? { target: report } : {})}
        onClose={() => setReport(null)}
        onBlocked={() => {
          setReport(null);
          onBlocked();
        }}
      />
    </div>
  );
}
