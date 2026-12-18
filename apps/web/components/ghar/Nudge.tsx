'use client';

import { useCallback, useState } from 'react';
import { formatDate, formatTime, type MessageKey } from '@flatrimony/i18n';
import { NUDGE_TEMPLATES, type Me, type NudgeTemplate, type Nudges } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { fetchNudges, sendNudge } from '../../lib/client/stay';
import { MemberShell } from '../member/MemberShell';
import { Notice } from '../ui';
import { GharPage, useOnOpen, useStayFor } from './pieces';

export function NudgeScreen() {
  return <MemberShell>{(me) => <Nudge me={me} />}</MemberShell>;
}

/**
 * Send a nudge on the website (v1.2; FR-HOME-03; docs/06 §8.14), as on Android: a template
 * reminder to everyone else living there. Nobody sees who sent it (the page says so, and says
 * when there are only two of you). Three a day per member.
 */
function Nudge({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { stay, load: loadStay, unreadable, living } = useStayFor(me.id);
  const [nudges, setNudges] = useState<Nudges | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const s = await loadStay();
    if (!s) return;
    const res = await fetchNudges(s.id);
    if (res.ok) setNudges(res.data);
    else setNotice({ tone: 'error', key: 'nudges.error' });
  }, [loadStay]);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const canSend = stay?.status === 'active' && (nudges?.leftToday ?? 0) > 0;
  const send = async (template: NudgeTemplate) => {
    if (!stay || busy) return;
    setBusy(true);
    try {
      const res = await sendNudge(stay.id, template);
      if (res.ok) setNotice({ tone: 'info', key: 'nudges.sent' });
      else if (res.code === 'nudge.daily_limit') setNotice({ tone: 'info', key: 'nudges.limit' });
      else setNotice({ tone: 'error', key: 'nudges.error' });
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <GharPage
      title={t('nudges.title')}
      intro={t('nudges.intro')}
      failed={unreadable ? () => void load() : undefined}
    >
      {living.length === 2 ? (
        <p className="muted small" data-testid="nudge-two">
          {t('nudges.twoOfYou')}
        </p>
      ) : null}
      {notice ? <Notice tone={notice.tone}>{t(notice.key)}</Notice> : null}
      {nudges === null && !notice ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {nudges ? (
        <>
          <p
            className={canSend ? 'label mine' : 'label muted'}
            aria-live="polite"
            data-testid="nudge-left"
          >
            {t('nudges.left', { count: nudges.leftToday })}
          </p>
          <ul className="tiles">
            {NUDGE_TEMPLATES.map((tpl) => (
              <li key={tpl}>
                <button
                  type="button"
                  className="tile"
                  onClick={() => void send(tpl)}
                  disabled={!canSend}
                  aria-disabled={busy || undefined}
                  data-testid={`nudge-${tpl}`}
                >
                  <span className="tile-title">{t(`nudges.templates.${tpl}`)}</span>
                </button>
              </li>
            ))}
          </ul>
          <h2 className="h3">{t('nudges.recent')}</h2>
          {nudges.data.length === 0 ? (
            <p className="muted">{t('nudges.none')}</p>
          ) : (
            <ul className="plain" data-testid="nudge-recent">
              {nudges.data.map((n, i) => (
                <li key={`${n.createdAt}-${i}`} className="share-row">
                  <span>{t(`nudges.templates.${n.template}`)}</span>
                  <span className="muted small">
                    {formatDate(n.createdAt, locale)}, {formatTime(n.createdAt, locale)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </GharPage>
  );
}
