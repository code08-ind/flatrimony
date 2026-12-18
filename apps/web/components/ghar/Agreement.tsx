'use client';

import { useCallback, useState } from 'react';
import { wholeNumberTyped } from '@flatrimony/client';
import { formatDate, formatINR, type MessageKey } from '@flatrimony/i18n';
import {
  AGREEMENT_LIMITS,
  AgreementTerms,
  HOUSE_RULES,
  HOUSE_RULE_QUESTIONS,
  type HouseAgreement,
  type HouseRuleQuestion,
  type Me,
} from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { fetchAgreements, signAgreement, writeAgreement } from '../../lib/client/stay';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice, RadioChips } from '../ui';
import { GharPage, TextField, useOnOpen, useStayFor } from './pieces';

export function AgreementScreen() {
  return <MemberShell>{(me) => <Agreement me={me} />}</MemberShell>;
}

type Draft = Partial<Record<HouseRuleQuestion, string>> & { noticeDays: string; notes: string };
const names = (people: { displayName: string }[]) => people.map((p) => p.displayName).join(', ');

/**
 * The house agreement on the website (v1.2; FR-HOME-04; docs/06 §8.14), as on Android: quiet
 * hours, guests, cleaning, bills, groceries, notice before moving out and the deposit shares,
 * signed by everyone living there. A change is a new version that everyone signs again; earlier
 * versions stay listed.
 */
function Agreement({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { stay, load: loadStay, unreadable, canWrite } = useStayFor(me.id);
  const [versions, setVersions] = useState<HouseAgreement[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const s = await loadStay();
    if (!s) return;
    const res = await fetchAgreements(s.id);
    if (res.ok) setVersions(res.data.data);
    else setNotice({ tone: 'error', key: 'agreement.error' });
  }, [loadStay]);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const latest = versions?.[0];
  const option = (v: string) => t(`houseRules.options.${v}` as MessageKey);
  const edit = () =>
    setDraft(
      latest
        ? { ...latest.terms, noticeDays: String(latest.terms.noticeDays) }
        : { noticeDays: '30', notes: '' },
    );

  const save = async () => {
    if (!stay || !draft || busy) return;
    const terms = AgreementTerms.safeParse({
      ...draft,
      noticeDays: wholeNumberTyped(draft.noticeDays),
    });
    if (!terms.success) return setNotice({ tone: 'error', key: 'agreement.invalid' });
    setBusy(true);
    try {
      const res = await writeAgreement(stay.id, terms.data);
      if (!res.ok) return setNotice({ tone: 'error', key: 'agreement.error' });
      setDraft(null);
      setNotice(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const sign = async () => {
    if (!latest || busy) return;
    setBusy(true);
    try {
      const res = await signAgreement(latest.id);
      if (res.ok) {
        setNotice(null);
        setVersions((v) => (v ? [res.data, ...v.slice(1)] : v));
      } else if (res.code === 'agreement.superseded') {
        setNotice({ tone: 'info', key: 'agreement.superseded' });
        await load();
      } else setNotice({ tone: 'error', key: 'agreement.error' });
    } finally {
      setBusy(false);
    }
  };

  const mustSign = !!latest?.waitingFor.some((w) => w.userId === me.id);

  return (
    <GharPage
      title={t('agreement.title')}
      intro={t('agreement.intro')}
      failed={unreadable ? () => void load() : undefined}
    >
      {notice ? <Notice tone={notice.tone}>{t(notice.key)}</Notice> : null}
      {versions === null && !notice ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {versions && !draft && !latest ? (
        <p data-testid="agreement-none">{t('agreement.none')}</p>
      ) : null}
      {latest && !draft ? (
        <section className="panel" data-testid="agreement-latest" aria-labelledby="agreement-v">
          <h2 id="agreement-v" className="h3">
            {t('agreement.version', { version: latest.version })}
          </h2>
          <p className="muted small">
            {t('agreement.writtenOn', { date: formatDate(latest.createdAt, locale) })}
          </p>
          <dl className="terms">
            {HOUSE_RULE_QUESTIONS.map((q) => (
              <div key={q}>
                <dt>{t(`houseRules.questions.${q}` as MessageKey)}</dt>
                <dd>{option(latest.terms[q])}</dd>
              </div>
            ))}
            <div>
              <dt>{t('agreement.noticeDays')}</dt>
              <dd>{t('agreement.noticeValue', { count: latest.terms.noticeDays })}</dd>
            </div>
            {latest.terms.notes ? (
              <div>
                <dt>{t('agreement.notes')}</dt>
                <dd className="pre">{latest.terms.notes}</dd>
              </div>
            ) : null}
            <div>
              <dt>{t('agreement.deposits')}</dt>
              <dd className="pre">
                {latest.deposits.length
                  ? latest.deposits
                      .map((d) => `${d.displayName}: ${formatINR(d.amountInr, locale)}`)
                      .join('\n')
                  : t('agreement.depositsNone')}
              </dd>
            </div>
          </dl>
          <p data-testid="agreement-signed-by">
            {t('agreement.signedBy', { names: names(latest.signatures) })}
          </p>
          <p
            className={latest.allSigned ? 'label done' : 'label muted'}
            data-testid="agreement-status"
          >
            {latest.allSigned
              ? t('agreement.allSigned')
              : t('agreement.waitingFor', { names: names(latest.waitingFor) })}
          </p>
        </section>
      ) : null}
      {mustSign && !draft && canWrite ? (
        <Button busy={busy} onClick={() => void sign()} testId="agreement-sign">
          {t('agreement.sign')}
        </Button>
      ) : null}
      {versions && !draft && canWrite ? (
        <Button variant="secondary" onClick={edit} testId="agreement-edit">
          {latest ? t('agreement.change') : t('agreement.write')}
        </Button>
      ) : null}
      {draft ? (
        <form
          className="stack panel"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          data-testid="agreement-form"
        >
          {HOUSE_RULE_QUESTIONS.map((q) => (
            <RadioChips
              key={q}
              legend={t(`houseRules.questions.${q}` as MessageKey)}
              options={HOUSE_RULES[q].map((value) => ({ value, label: option(value) }))}
              value={draft[q]}
              onChange={(value) => setDraft((d) => ({ ...d!, [q]: value }))}
            />
          ))}
          <TextField
            label={t('agreement.noticeDays')}
            value={draft.noticeDays}
            onChange={(v) => setDraft((d) => ({ ...d!, noticeDays: v }))}
            inputMode="numeric"
            maxLength={2}
            testId="agreement-notice"
          />
          <TextField
            label={t('agreement.notes')}
            value={draft.notes}
            onChange={(v) => setDraft((d) => ({ ...d!, notes: v }))}
            multiline
            maxLength={AGREEMENT_LIMITS.notesMaxChars}
            placeholder={t('agreement.notesPlaceholder')}
            testId="agreement-notes"
          />
          <div className="actions">
            <Button type="submit" busy={busy} testId="agreement-save">
              {t('agreement.save')}
            </Button>
            <Button variant="secondary" onClick={() => setDraft(null)}>
              {t('agreement.cancel')}
            </Button>
          </div>
        </form>
      ) : null}
      {versions && versions.length > 1 && !draft ? (
        <section
          className="stack"
          data-testid="agreement-earlier"
          aria-labelledby="agreement-earlier"
        >
          <h2 id="agreement-earlier" className="h3">
            {t('agreement.earlier')}
          </h2>
          <ul className="plain">
            {versions.slice(1).map((v) => (
              <li key={v.id} className="muted">
                {t('agreement.version', { version: v.version })} ·{' '}
                {t('agreement.signedBy', { names: names(v.signatures) })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </GharPage>
  );
}
