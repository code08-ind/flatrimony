'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  anchorComplete,
  canAddPhoto,
  clampBudget,
  DEFAULT_MINUTES,
  habitsComplete,
  LANGUAGE_CODES,
  languageName,
  moveInWindowOver,
  parseCourseEnd,
  preferencesWith,
  sameAnswers,
  sameSet,
  todayIst,
  toggleLanguage,
  withMainFirst,
  type AnchorDraft,
  type CourseEndProblem,
  type HabitAnswers,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { humanText, LIMITS, MePatch, type Lifestyle, type Me } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import type { Part } from '../../lib/profile-parts';
import { useMe } from '../../lib/client/me';
import {
  addProfilePhoto,
  removePhoto,
  reorderPhotos,
  useProfileSave,
  useReference,
} from '../../lib/client/profile';
import { AnchorPicker } from '../AnchorPicker';
import { ConfirmDialog } from '../listing/pieces';
import { MemberShell } from '../member/MemberShell';
import {
  AreaPicker,
  BudgetPicker,
  HabitPicker,
  MoveInPicker,
  useAreas,
  type MoveInRange,
} from '../pickers';
import { Button, Notice, RadioChips } from '../ui';

export function EditScreen({ part }: { part: Part }) {
  return (
    <MemberShell>
      {(me) =>
        part === 'basics' ? (
          <EditBasics me={me} />
        ) : part === 'budget' ? (
          <EditBudget me={me} />
        ) : part === 'anchor' ? (
          <EditAnchor me={me} />
        ) : part === 'areas' ? (
          <EditAreas me={me} />
        ) : part === 'habits' ? (
          <EditHabits me={me} />
        ) : part === 'scenarios' ? (
          <EditScenarios me={me} />
        ) : (
          <EditPhotos me={me} />
        )
      }
    </MemberShell>
  );
}

/** One editor page: title, back to the editor, the fields, and Save (sent only when changed). */
function EditFrame({
  title,
  subtitle,
  dirty,
  canSave = true,
  saving,
  onSave,
  children,
}: {
  title: string;
  subtitle?: string;
  dirty: boolean;
  canSave?: boolean;
  saving: ReturnType<typeof useProfileSave>;
  onSave: () => void;
  children: ReactNode;
}) {
  const { t, locale } = useT();
  const router = useRouter();
  const back = `/${locale}/profile/biodata`;
  useEffect(() => {
    if (saving.saved) router.push(back);
  }, [saving.saved, router, back]);
  // Leaving with unsaved changes asks first (a reload or closing the tab).
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <form
      className="stack editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && canSave) onSave();
      }}
    >
      <Link className="back-link" href={back}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {subtitle ? <p className="muted">{subtitle}</p> : null}
      {children}
      {saving.error ? <Notice tone="error">{t(saving.error)}</Notice> : null}
      <Button type="submit" busy={saving.busy} disabled={!dirty || !canSave} testId="edit-save">
        {t('profile.editor.save')}
      </Button>
    </form>
  );
}

const NAME = humanText(LIMITS.displayNameMaxChars);
const BIO = MePatch.shape.bio;
const COLLEGE = humanText(LIMITS.collegeNameMaxChars);
const COURSE_END_ERROR: Record<CourseEndProblem, MessageKey> = {
  incomplete: 'profile.basics.courseEndIncomplete',
  invalid: 'profile.basics.courseEndInvalid',
  out_of_range: 'profile.basics.courseEndRange',
};

/** First name, bio and languages (FR-BIO-01); for students the college and course end (FR-BIO-09). */
function EditBasics({ me }: { me: Me }) {
  const { t } = useT();
  const saving = useProfileSave();
  const [name, setName] = useState(me.displayName);
  const [bio, setBio] = useState(me.bio ?? '');
  const [languages, setLanguages] = useState<string[]>(me.languages);
  const [atMax, setAtMax] = useState(false);
  const [college, setCollege] = useState(me.collegeName ?? '');
  const [endYear0, endMonth0] = (me.courseEndDate ?? '').split('-');
  const [endMonth, setEndMonth] = useState(endMonth0 ? String(Number(endMonth0)) : '');
  const [endYear, setEndYear] = useState(endYear0 ?? '');

  const isStudent = me.category === 'student';
  const collegeValue = college.trim() === '' ? null : college.trim();
  const collegeOk = collegeValue === null || COLLEGE.safeParse(collegeValue).success;
  const today = todayIst(Date.now());
  const courseEnd =
    endMonth.trim() === '' && endYear.trim() === ''
      ? null
      : parseCourseEnd(endMonth.trim(), endYear.trim(), today);
  const courseEndOk = courseEnd === null || courseEnd.ok;
  const courseEndValue = courseEnd?.ok ? courseEnd.iso : null;
  const studiesDirty =
    isStudent &&
    (collegeValue !== (me.collegeName ?? null) ||
      (courseEndOk && courseEndValue !== (me.courseEndDate ?? null)));
  const nameOk = NAME.safeParse(name).success;
  const bioValue = bio.trim() === '' ? null : bio;
  const bioOk = BIO.safeParse(bioValue).success;
  const dirty =
    name !== me.displayName ||
    bioValue !== (me.bio ?? null) ||
    !sameSet(languages, me.languages) ||
    studiesDirty;
  const shown = [
    ...LANGUAGE_CODES,
    ...me.languages.filter((c) => !LANGUAGE_CODES.includes(c as never)),
  ];

  return (
    <EditFrame
      title={t('profile.basics.title')}
      dirty={dirty}
      canSave={nameOk && bioOk && (!isStudent || (collegeOk && courseEndOk))}
      saving={saving}
      onSave={() =>
        void saving.save('/me', 'PATCH', {
          displayName: NAME.parse(name),
          bio: bioValue,
          languages,
          ...(isStudent ? { collegeName: collegeValue, courseEndDate: courseEndValue } : {}),
        })
      }
    >
      <label className="field">
        <span>{t('profile.basics.nameLabel')}</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="given-name"
          maxLength={LIMITS.displayNameMaxChars}
          data-testid="basics-name"
        />
      </label>
      {!nameOk ? (
        <Notice tone="error">
          {t(name.trim() === '' ? 'profile.basics.nameRequired' : 'onboarding.about.nameInvalid')}
        </Notice>
      ) : null}
      <p className="muted small">
        {t(me.isIdentityVerified ? 'profile.basics.dobVerified' : 'profile.basics.dobNote')}
      </p>
      <label className="field">
        <span>{t('profile.basics.bioLabel')}</span>
        <textarea
          value={bio}
          rows={4}
          placeholder={t('profile.basics.bioPlaceholder')}
          maxLength={LIMITS.bioMaxChars + 100}
          onChange={(e) => setBio(e.target.value)}
          data-testid="basics-bio"
        />
      </label>
      <p className={bioOk ? 'muted small end' : 'small end error-text'} aria-live="polite">
        {t('profile.basics.bioCount', { count: [...bio.trim()].length, max: LIMITS.bioMaxChars })}
      </p>
      <fieldset className="group">
        <legend>{t('profile.basics.languages')}</legend>
        <div className="chips">
          {shown.map((code) => (
            <label key={code} className="chip">
              <input
                type="checkbox"
                checked={languages.includes(code)}
                onChange={() => {
                  const next = toggleLanguage(languages, code);
                  setAtMax(next === null);
                  if (next) setLanguages(next);
                }}
              />
              <span>{languageName(t, code)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {atMax ? (
        <Notice tone="info">
          {t('profile.basics.languagesMax', { max: LIMITS.languagesMax })}
        </Notice>
      ) : null}
      {isStudent ? (
        <fieldset className="group" data-testid="studies">
          <legend>{t('profile.basics.studies')}</legend>
          <p className="muted small">{t('profile.basics.studiesNote')}</p>
          <label className="field">
            <span>{t('profile.basics.college')}</span>
            <input
              value={college}
              placeholder={t('profile.basics.collegePlaceholder')}
              maxLength={LIMITS.collegeNameMaxChars + 20}
              onChange={(e) => setCollege(e.target.value)}
              data-testid="college-name"
            />
          </label>
          {!collegeOk ? (
            <Notice tone="error">
              {t('profile.basics.collegeInvalid', { max: LIMITS.collegeNameMaxChars })}
            </Notice>
          ) : null}
          <p className="label">{t('profile.basics.courseEnd')}</p>
          <div className="date-row">
            <label className="field">
              <span className="visually-hidden">{t('profile.basics.monthLabel')}</span>
              <input
                inputMode="numeric"
                value={endMonth}
                placeholder={t('profile.basics.month')}
                onChange={(e) => setEndMonth(e.target.value.replace(/\D/g, '').slice(0, 2))}
                data-testid="course-end-month"
              />
            </label>
            <label className="field">
              <span className="visually-hidden">{t('profile.basics.yearLabel')}</span>
              <input
                inputMode="numeric"
                value={endYear}
                placeholder={t('profile.basics.year')}
                onChange={(e) => setEndYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
                data-testid="course-end-year"
              />
            </label>
          </div>
          {courseEnd && !courseEnd.ok ? (
            <Notice tone="error">
              {t(COURSE_END_ERROR[courseEnd.problem], {
                from: Number(today.slice(0, 4)) - 1,
                to: Number(today.slice(0, 4)) + 8,
              })}
            </Notice>
          ) : null}
        </fieldset>
      ) : null}
    </EditFrame>
  );
}

/** Budget, move-in window and lease (FR-BIO-02; PUT /me/preferences). */
function EditBudget({ me }: { me: Me }) {
  const { t } = useT();
  const saving = useProfileSave();
  const p = me.preferences;
  const initial = clampBudget(p?.budgetMinInr ?? 10_000, p?.budgetMaxInr ?? 20_000);
  const [min, setMin] = useState(initial.min);
  const [max, setMax] = useState(initial.max);
  const [range, setRange] = useState<MoveInRange>({ from: p?.moveInFrom, to: p?.moveInTo });
  const [lease, setLease] = useState(p?.leaseMonths ?? LIMITS.leaseMonths.default);
  if (!p) return <p className="muted">{t('profile.editor.notSet')}</p>;
  const dirty =
    min !== p.budgetMinInr ||
    max !== p.budgetMaxInr ||
    range.from !== p.moveInFrom ||
    range.to !== p.moveInTo ||
    lease !== p.leaseMonths;
  return (
    <EditFrame
      title={t('profile.editor.budgetDates')}
      dirty={dirty}
      canSave={!!range.from && !!range.to}
      saving={saving}
      onSave={() =>
        void saving.save(
          '/me/preferences',
          'PUT',
          preferencesWith(p, {
            budgetMinInr: min,
            budgetMaxInr: max,
            moveInFrom: range.from!,
            moveInTo: range.to!,
            leaseMonths: lease,
          }),
        )
      }
    >
      <BudgetPicker
        min={min}
        max={max}
        onChange={(lo, hi) => {
          setMin(lo);
          setMax(hi);
        }}
      />
      <p className="overline">{t('onboarding.moveIn.overline')}</p>
      <MoveInPicker range={range} onRange={setRange} lease={lease} onLease={setLease} />
    </EditFrame>
  );
}

/** Office or college (FR-BIO-03; PUT /me/anchor), with the commute zone previewed. */
function EditAnchor({ me }: { me: Me }) {
  const { t } = useT();
  const saving = useProfileSave();
  const areas = useAreas();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [anchor, setAnchor] = useState<AnchorDraft>(
    me.anchor
      ? { ...me.anchor }
      : {
          kind: me.category === 'student' ? 'college' : 'office',
          travelMode: 'metro_transit',
          maxCommuteMin: DEFAULT_MINUTES,
        },
  );
  const saved = me.anchor;
  const dirty =
    !saved ||
    saved.kind !== anchor.kind ||
    saved.label !== anchor.label ||
    saved.location.lat !== anchor.location?.lat ||
    saved.location.lng !== anchor.location?.lng ||
    saved.travelMode !== anchor.travelMode ||
    saved.maxCommuteMin !== anchor.maxCommuteMin;
  return (
    <EditFrame
      title={t('anchor.editTitle')}
      dirty={dirty}
      canSave={anchorComplete(anchor)}
      saving={saving}
      onSave={() => {
        if (!anchorComplete(anchor)) return;
        void saving.save('/me/anchor', 'PUT', {
          kind: anchor.kind,
          label: anchor.label,
          location: anchor.location,
          travelMode: anchor.travelMode,
          maxCommuteMin: anchor.maxCommuteMin,
        });
      }}
    >
      <AnchorPicker value={anchor} onChange={setAnchor} areas={areas.areas ?? []} />
      {saved ? (
        (me.preferences?.areaIds.length ?? 0) > 0 ? (
          <Button variant="secondary" onClick={() => setConfirmRemove(true)} testId="anchor-remove">
            {t('anchor.remove')}
          </Button>
        ) : (
          <Notice tone="info">{t('anchor.removeNeedsAreas')}</Notice>
        )
      ) : null}
      <ConfirmDialog
        open={confirmRemove}
        title={t('anchor.removeConfirmTitle')}
        body={t('anchor.removeConfirmBody')}
        confirmLabel={t('anchor.remove')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          setConfirmRemove(false);
          void saving.save('/me/anchor', 'DELETE');
        }}
        onCancel={() => setConfirmRemove(false)}
      />
    </EditFrame>
  );
}

/** Up to 3 preferred areas (FR-BIO-02); one stays while there is no office or college. */
function EditAreas({ me }: { me: Me }) {
  const { t, locale } = useT();
  const saving = useProfileSave();
  const reference = useAreas();
  const [selected, setSelected] = useState<number[]>(me.preferences?.areaIds ?? []);
  const prefs = me.preferences;
  if (!prefs) return <p className="muted">{t('profile.editor.notSet')}</p>;
  const windowOver = moveInWindowOver(prefs, todayIst(Date.now()));
  return (
    <EditFrame
      title={t('profile.editor.areas')}
      subtitle={t('onboarding.commute.subtitle')}
      dirty={!sameSet(selected, prefs.areaIds)}
      canSave={!windowOver && (selected.length > 0 || !!me.anchor)}
      saving={saving}
      onSave={() =>
        void saving.save('/me/preferences', 'PUT', preferencesWith(prefs, { areaIds: selected }))
      }
    >
      {windowOver ? (
        <div className="stack">
          <Notice tone="info">{t('profile.editor.windowOver')}</Notice>
          <Link className="btn btn-secondary" href={`/${locale}/profile/edit/budget`}>
            {t('profile.editor.updateDates')}
          </Link>
        </div>
      ) : null}
      <AreaPicker selected={selected} onChange={setSelected} reference={reference} />
    </EditFrame>
  );
}

const FREQUENCY = ['never', 'rarely', 'sometimes', 'often'] as const;
const WORK_MODES = ['office', 'hybrid', 'wfh', 'night_shift', 'student'] as const;
type Optional = Pick<Lifestyle, 'cooksAtHome' | 'drinking' | 'guests' | 'parties' | 'workMode'>;

/** The six core habits plus the optional ones (FR-BIO-04); choosing an optional answer again clears it. */
function EditHabits({ me }: { me: Me }) {
  const { t } = useT();
  const saving = useProfileSave();
  const l = me.lifestyle;
  const [core, setCore] = useState<HabitAnswers>({
    bedtime: l?.bedtime,
    wakeTime: l?.wakeTime,
    cleaning: l?.cleaning,
    smoking: l?.smoking,
    pets: l?.pets,
    food: l?.food,
  });
  const [extra, setExtra] = useState<Optional>({
    cooksAtHome: l?.cooksAtHome,
    drinking: l?.drinking,
    guests: l?.guests,
    parties: l?.parties,
    workMode: l?.workMode,
  });
  const answers = { ...core, ...extra };
  const dirty = !me.lifestyle || !sameAnswers(answers, me.lifestyle);
  const toggle = <K extends keyof Optional>(key: K, value: Optional[K]) =>
    setExtra((cur) => ({ ...cur, [key]: cur[key] === value ? undefined : value }));
  const optional = <K extends keyof Optional>(
    key: K,
    legend: string,
    options: { value: NonNullable<Optional[K]>; label: string }[],
  ) => (
    <fieldset className="group">
      <legend>{legend}</legend>
      <div className="chips">
        {options.map((o) => (
          <label key={String(o.value)} className="chip">
            <input
              type="checkbox"
              checked={extra[key] === o.value}
              onChange={() => toggle(key, o.value as Optional[K])}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
  return (
    <EditFrame
      title={t('profile.editor.habits')}
      dirty={dirty}
      canSave={habitsComplete(core)}
      saving={saving}
      onSave={() => {
        if (!habitsComplete(core)) return;
        const body = {
          ...core,
          ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined)),
        };
        void saving.save('/me/lifestyle', 'PUT', body);
      }}
    >
      <HabitPicker value={core} onChange={setCore} />
      <h2>{t('profile.habitsMore.title')}</h2>
      {optional('cooksAtHome', t('profile.habitsMore.cooksAtHome'), [
        { value: true, label: t('profile.habitsMore.yes') },
        { value: false, label: t('profile.habitsMore.no') },
      ])}
      {(['drinking', 'guests', 'parties'] as const).map((key) => (
        <div key={key}>
          {optional(
            key,
            t(`profile.habitsMore.${key}`),
            FREQUENCY.map((f) => ({ value: f, label: t(`profile.habitsMore.${f}`) })),
          )}
        </div>
      ))}
      {optional(
        'workMode',
        t('profile.habitsMore.workMode'),
        WORK_MODES.map((m) => ({ value: m, label: t(`profile.habitsMore.${m}`) })),
      )}
    </EditFrame>
  );
}

/** Scenario questions (FR-BIO-06): saves the answered ones (PUT upserts). */
function EditScenarios({ me }: { me: Me }) {
  const { t } = useT();
  const saving = useProfileSave();
  const reference = useReference();
  const [answers, setAnswers] = useState<Record<string, string>>(
    Object.fromEntries((me.scenarioAnswers ?? []).map((a) => [a.questionId, a.optionId])),
  );
  const changed = Object.entries(answers).filter(
    ([q, o]) => !me.scenarioAnswers?.some((a) => a.questionId === q && a.optionId === o),
  );
  return (
    <EditFrame
      title={t('profile.scenarios.title')}
      subtitle={t('profile.scenarios.subtitle')}
      dirty={changed.length > 0}
      saving={saving}
      onSave={() =>
        void saving.save(
          '/me/scenario-answers',
          'PUT',
          changed.map(([questionId, optionId]) => ({ questionId, optionId })),
        )
      }
    >
      {!reference.data && !reference.failed ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {reference.failed ? (
        <div className="stack">
          <Notice tone="error">{t('profile.scenarios.loadFailed')}</Notice>
          <Button variant="secondary" onClick={() => void reference.retry()}>
            {t('profile.scenarios.retry')}
          </Button>
        </div>
      ) : null}
      {reference.data?.scenarioQuestions.map((q) => (
        <RadioChips
          key={q.id}
          legend={q.prompt}
          options={q.options.map((o) => ({ value: o.id, label: o.label }))}
          value={answers[q.id]}
          onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))}
        />
      ))}
    </EditFrame>
  );
}

/** Photos (FR-BIO-07): add, make main, remove (at least one stays); each change is saved at once. */
function EditPhotos({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { etag, set, refresh } = useMe();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const run = async (
    key: string,
    work: () => Promise<{ ok: boolean; error?: MessageKey; status?: number }>,
  ) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      const res = await work();
      if (res.status === 412) await refresh();
      if (!res.ok && res.error) setError(res.error);
    } catch {
      setError('profile.photos.errors.failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack editor">
      <Link className="back-link" href={`/${locale}/profile/biodata`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('profile.photos.title')}</h1>
      <p className="muted">{t('profile.photos.hint')}</p>
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      <ul className="photo-grid">
        {me.photos.map((p, i) => (
          <li key={p.id} data-testid={`photo-slot-${i}`} aria-busy={busy === p.id}>
            <img src={p.url} alt="" />
            <div className="photo-badges">
              {i === 0 ? (
                <span className="pill pill-surface">{t('profile.photos.main')}</span>
              ) : null}
              {p.moderationStatus === 'pending' ? (
                <span className="pill pill-subtle">{t('profile.photos.pending')}</span>
              ) : null}
              {p.moderationStatus === 'rejected' ? (
                <span className="pill pill-subtle">{t('profile.photos.rejected')}</span>
              ) : null}
            </div>
            <div className="photo-actions">
              {i > 0 ? (
                <button
                  type="button"
                  className="share-chip"
                  disabled={!!busy}
                  onClick={() =>
                    void run(p.id, async () => {
                      const res = await reorderPhotos(
                        withMainFirst(
                          me.photos.map((x) => x.id),
                          p.id,
                        ),
                        etag,
                      );
                      if (res.ok) set(res.me, res.etag);
                      return res;
                    })
                  }
                  data-testid={`photo-main-${i}`}
                >
                  {t('profile.photos.makeMainN', { n: i + 1 })}
                </button>
              ) : null}
              <button
                type="button"
                className="share-chip"
                disabled={!!busy || me.photos.length <= 1}
                onClick={() => setRemoving(p.id)}
                data-testid={`photo-remove-${i}`}
              >
                {t('profile.photos.removeN', { n: i + 1 })}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {canAddPhoto(me) ? (
        <>
          <input
            ref={input}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              void run('add', async () => {
                const res = await addProfilePhoto(file, me.photos.length, etag);
                if (res.ok) await refresh();
                return res;
              });
            }}
            data-testid="photo-input"
          />
          <Button
            busy={busy === 'add'}
            disabled={!!busy && busy !== 'add'}
            onClick={() => input.current?.click()}
            testId="photo-add"
          >
            {busy === 'add' ? t('profile.photos.uploading') : t('profile.photos.add')}
          </Button>
        </>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        title={t('profile.photos.removeConfirmTitle')}
        body={t('profile.photos.removeConfirmBody')}
        confirmLabel={t('profile.photos.remove')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          const id = removing;
          setRemoving(null);
          if (id)
            void run(id, async () => {
              const res = await removePhoto(id, etag);
              if (res.ok) await refresh();
              return res;
            });
        }}
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}
