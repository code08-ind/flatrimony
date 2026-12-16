'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import {
  formatInr,
  habitLabels,
  IMPORTANCE_ATTRIBUTES,
  IMPORTANCE_LEVELS,
  importanceDirty,
  importanceKey,
  importanceOf,
  importanceToSave,
  languageName,
} from '@flatrimony/client';
import { CommuteZone, type ImportanceMap, type Me } from '@flatrimony/shared';
import { api } from '../../lib/client/api';
import { useT } from '../../lib/client/app-context';
import { useProfileSave, useReference } from '../../lib/client/profile';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice } from '../ui';

export function BiodataScreen() {
  return <MemberShell>{(me) => <Biodata me={me} />}</MemberShell>;
}

/**
 * The Flat Biodata editor on the website (docs/06 §8.13; FR-BIO-01..08; design M35), as on Android:
 * one card per part with an Edit link, importance set here, scenarios, photos and pause. Each part
 * saves through its own endpoint; "Save changes" saves the importance choices.
 */
function Biodata({ me }: { me: Me }) {
  const { t, locale } = useT();
  const reference = useReference();
  const saving = useProfileSave();
  const pausing = useProfileSave();
  const [zone, setZone] = useState<CommuteZone['status'] | null>(null);
  const [importance, setImportance] = useState<ImportanceMap>(me.importance);
  const [savedNote, setSavedNote] = useState(false);
  const savedKey = importanceKey(me.importance);
  useEffect(() => setImportance(me.importance), [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const anchorKey = me.anchor
    ? [
        me.anchor.location.lat,
        me.anchor.location.lng,
        me.anchor.travelMode,
        me.anchor.maxCommuteMin,
      ].join()
    : null;
  useEffect(() => {
    if (!anchorKey) return setZone(null);
    let live = true;
    void api('/me/commute-zone')
      .then((res) => live && setZone(CommuteZone.safeParse(res.body).data?.status ?? null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [anchorKey]);

  const dirty = importanceDirty(importance, me.importance);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    }).format(new Date(`${iso}T00:00:00Z`));
  const monthYear = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${iso}T00:00:00Z`));
  const areaNames = (me.preferences?.areaIds ?? [])
    .map((id) => reference.data?.areas.find((a) => a.id === id)?.name)
    .filter((n): n is string => !!n);
  const edit = (part: string) => `/${locale}/profile/edit/${part}`;

  return (
    <div className="stack biodata">
      <Link className="back-link" href={`/${locale}/home`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('profile.editor.title')}</h1>
      <div className="panel">
        <p className="h3">{me.displayName}</p>
        <div
          className="progress"
          role="progressbar"
          aria-label={t('profile.complete', { percent: me.biodataCompletion })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={me.biodataCompletion}
        >
          <div className="progress-fill" style={{ width: `${me.biodataCompletion}%` }} />
        </div>
        <p className="label">{t('profile.complete', { percent: me.biodataCompletion })}</p>
      </div>

      <Section title={t('profile.editor.basics')} href={edit('basics')} testId="section-basics">
        <p>
          {[
            me.age !== null
              ? t('profile.nameAge', { name: me.displayName, age: me.age })
              : me.displayName,
            ...me.languages.map((l) => languageName(t, l)),
          ].join(' · ')}
        </p>
        {me.category === 'student' && (me.collegeName || me.courseEndDate) ? (
          <p>
            {[
              me.collegeName,
              me.courseEndDate
                ? t('profile.basics.courseEndShort', { date: monthYear(me.courseEndDate) })
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : null}
        <p className="muted">{me.bio ?? t('profile.editor.noBio')}</p>
      </Section>

      <Section
        title={t('profile.editor.budgetDates')}
        href={edit('budget')}
        testId="section-budget"
      >
        {me.preferences ? (
          <>
            <p>
              {formatInr(me.preferences.budgetMinInr)}–{formatInr(me.preferences.budgetMaxInr)} ·{' '}
              {day(me.preferences.moveInFrom)}–{day(me.preferences.moveInTo)}
            </p>
            <p className="muted">
              {t('profile.editor.lease', { months: me.preferences.leaseMonths })}
            </p>
          </>
        ) : (
          <p className="muted">{t('profile.editor.notSet')}</p>
        )}
      </Section>

      <Section title={t('anchor.editTitle')} href={edit('anchor')} testId="section-anchor">
        {me.anchor ? (
          <>
            <p>{me.anchor.label}</p>
            <p className="muted">
              {t('anchor.summary', {
                mode: t(`anchor.modes.${me.anchor.travelMode}`),
                n: me.anchor.maxCommuteMin,
              })}
            </p>
            {zone === 'computing' ? <p className="muted small">{t('anchor.computing')}</p> : null}
          </>
        ) : (
          <p className="muted">{t('anchor.notSet')}</p>
        )}
      </Section>

      <Section title={t('profile.editor.areas')} href={edit('areas')} testId="section-areas">
        {areaNames.length ? (
          <ul className="habit-chips">
            {areaNames.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : reference.failed && me.preferences?.areaIds.length ? (
          <p className="muted">{t('profile.editor.areasLoadFailed')}</p>
        ) : (
          <p className="muted">{t('profile.editor.noAreas')}</p>
        )}
      </Section>

      <Section title={t('profile.editor.habits')} href={edit('habits')} testId="section-habits">
        {me.lifestyle ? (
          <ul className="habit-chips">
            {habitLabels(me.lifestyle).map((h, i) => (
              <li key={i}>{`${t(h.attribute)}: ${h.key ? t(h.key) : h.text!}`}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">{t('profile.editor.notSet')}</p>
        )}
      </Section>

      <section className="panel" aria-labelledby="importance-title">
        <h2 id="importance-title">{t('profile.editor.importanceTitle')}</h2>
        <p className="muted">{t('profile.editor.importanceSub')}</p>
        {IMPORTANCE_ATTRIBUTES.map((attr) => (
          <fieldset key={attr} className="group">
            <legend className="label">{t(`profile.attributes.${attr}`)}</legend>
            <div className="segmented segmented-wide">
              {IMPORTANCE_LEVELS.map((level) => (
                <label key={level}>
                  <input
                    type="radio"
                    name={`importance-${attr}`}
                    checked={importanceOf(importance, attr) === level}
                    onChange={() => {
                      setSavedNote(false);
                      setImportance((m) => ({ ...m, [attr]: level }));
                    }}
                  />
                  <span>{t(`profile.editor.${level}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        {savedNote && !dirty ? <Notice tone="info">{t('profile.editor.saved')}</Notice> : null}
        {saving.error ? <Notice tone="error">{t(saving.error)}</Notice> : null}
        {dirty ? (
          <Button
            busy={saving.busy}
            onClick={() =>
              void saving
                .save('/me/importance', 'PUT', importanceToSave(importance))
                .then((ok) => setSavedNote(ok))
            }
            testId="save-importance"
          >
            {t('profile.editor.saveChanges')}
          </Button>
        ) : null}
      </section>

      <Section
        title={t('profile.editor.scenarios')}
        href={edit('scenarios')}
        testId="section-scenarios"
      >
        <p>
          {reference.data
            ? t('profile.editor.scenariosCount', {
                answered: me.scenarioAnswers?.length ?? 0,
                total: Math.max(
                  reference.data.scenarioQuestions.length,
                  me.scenarioAnswers?.length ?? 0,
                ),
              })
            : t('profile.scenarios.subtitle')}
        </p>
      </Section>

      <Section title={t('profile.editor.photos')} href={edit('photos')} testId="section-photos">
        {me.photos.length ? (
          <ul className="thumbs">
            {me.photos.map((p) => (
              <li key={p.id}>
                <img src={p.url} alt="" />
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{t('profile.photos.hint')}</p>
        )}
      </Section>

      <section className="panel" aria-labelledby="pause-title">
        <label className="check switch-row">
          <span>
            <strong id="pause-title">{t('profile.pause.title')}</strong>
            <span className="muted small block">{t('profile.pause.sub')}</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={me.isPaused}
            disabled={pausing.busy}
            onChange={(e) => void pausing.save('/me', 'PATCH', { isPaused: e.target.checked })}
            data-testid="pause-switch"
          />
        </label>
        {me.isPaused ? (
          <p className="muted small" role="status">
            {t('profile.pause.paused')}
          </p>
        ) : null}
        {pausing.error ? <Notice tone="error">{t(pausing.error)}</Notice> : null}
      </section>
    </div>
  );
}

function Section({
  title,
  href,
  testId,
  children,
}: {
  title: string;
  href: string;
  testId: string;
  children: ReactNode;
}) {
  const { t } = useT();
  return (
    <section className="panel" data-testid={testId}>
      <div className="panel-head">
        <h2>{title}</h2>
        <Link href={href} className="edit-link">
          {t('profile.editor.editShort')}
          <span className="visually-hidden"> {title}</span>
        </Link>
      </div>
      {children}
    </section>
  );
}
