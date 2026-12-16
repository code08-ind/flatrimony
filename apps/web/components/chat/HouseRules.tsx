'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { compareHouseRules } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import {
  HOUSE_RULES,
  HOUSE_RULE_QUESTIONS,
  HouseRulesAnswers,
  type HouseRuleQuestion,
  type HouseRules as Quiz,
} from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { fetchHouseRules, fetchMatch, saveHouseRules } from '../../lib/client/chat';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice, RadioChips } from '../ui';

export function HouseRulesScreen({ matchId }: { matchId: string }) {
  return <MemberShell>{() => <HouseRules matchId={matchId} />}</MemberShell>;
}

type Draft = Partial<Record<HouseRuleQuestion, string>>;

/**
 * The house-rules quiz of a match on the website (FR-CHAT-09), as on Android: five questions both
 * members answer; once both have, the answers side by side with what agrees. The other member's
 * answers show only after the caller's own are saved (the API keeps them back until then).
 */
function HouseRules({ matchId }: { matchId: string }) {
  const { t, locale } = useT();
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [other, setOther] = useState('');
  const [draft, setDraft] = useState<Draft>({});
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all([fetchHouseRules(matchId), fetchMatch(matchId, locale)]).then(([r, m]) => {
      if (!live) return;
      if (m.ok) setOther(m.data.other.displayName);
      if (!r.ok) return setStatus('error');
      setQuiz(r.data);
      setDraft(r.data.mine ?? {});
      setStatus('ready');
    });
    return () => {
      live = false;
    };
  }, [matchId, locale]);

  const answers = HouseRulesAnswers.safeParse(draft);
  const save = async () => {
    if (!answers.success || busy) return;
    setBusy(true);
    setNotice(null);
    const r = await saveHouseRules(matchId, answers.data);
    setBusy(false);
    if (!r.ok) return setNotice({ tone: 'error', key: 'houseRules.error' });
    setQuiz(r.data);
    setNotice({ tone: 'info', key: 'houseRules.saved' });
  };
  const option = (key: string) => t(`houseRules.options.${key}` as MessageKey);
  const compared = quiz?.mine && quiz.theirs ? compareHouseRules(quiz.mine, quiz.theirs) : null;

  return (
    <div className="stack">
      <Link className="back-link" href={`/${locale}/chat/${matchId}`}>
        <span aria-hidden="true">←</span>
        {t('chat.back')}
      </Link>
      <h1>{t('houseRules.title')}</h1>
      <p className="muted">{t('houseRules.intro', { name: other })}</p>
      {status === 'loading' ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : status === 'error' ? (
        <Notice tone="error">{t('houseRules.loadError')}</Notice>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {notice ? <Notice tone={notice.tone}>{t(notice.key)}</Notice> : null}
          {compared ? (
            <section
              className="panel"
              data-testid="house-rules-compare"
              aria-labelledby="hr-compare"
            >
              <h2 id="hr-compare">{t('houseRules.compare', { name: other })}</h2>
              <p className="label">{t('houseRules.sameCount', { count: compared.sameCount })}</p>
              <dl className="facts">
                {compared.rows.map((row) => (
                  <div key={row.question} className="fact fact-stack">
                    <dt>
                      {t(`houseRules.questions.${row.question}` as MessageKey)}{' '}
                      <span className="muted small">
                        {row.same ? `✓ ${t('houseRules.same')}` : t('houseRules.differ')}
                      </span>
                    </dt>
                    <dd className="muted">
                      {t('houseRules.you')}: {option(row.mine)} · {other}: {option(row.theirs)}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : quiz?.mine ? (
            <Notice tone="info">{t('houseRules.waiting', { name: other })}</Notice>
          ) : quiz?.theirsAnswered ? (
            <Notice tone="info">{t('houseRules.theirsHidden', { name: other })}</Notice>
          ) : null}
          {HOUSE_RULE_QUESTIONS.map((q) => (
            <RadioChips
              key={q}
              legend={t(`houseRules.questions.${q}` as MessageKey)}
              options={HOUSE_RULES[q].map((value) => ({ value, label: option(value) }))}
              value={draft[q]}
              onChange={(value) => setDraft((d) => ({ ...d, [q]: value }))}
            />
          ))}
          <Button type="submit" busy={busy} disabled={!answers.success} testId="house-rules-save">
            {t('houseRules.save')}
          </Button>
        </form>
      )}
    </div>
  );
}
