'use client';

import { useCallback, useState } from 'react';
import { addDays, istToday } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import {
  CHORE_LIMITS,
  ChoreRecurrence,
  type Chore,
  type ChoreRecurrence as Recurrence,
  type Me,
} from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { addChore, choreTurn, fetchChores, removeChore, updateChore } from '../../lib/client/stay';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice, RadioChips } from '../ui';
import {
  DayStepper,
  GharPage,
  TextField,
  useConfirm,
  useDay,
  useOnOpen,
  useStayFor,
} from './pieces';

export function ChoresScreen() {
  return <MemberShell>{(me) => <Chores me={me} />}</MemberShell>;
}

interface Draft {
  /** The chore being changed, or null for a new one. */
  id: string | null;
  title: string;
  recurrence: Recurrence;
  /** Every member living there, in turn order; `on` = in the rotation. */
  members: { userId: string; displayName: string; on: boolean }[];
  nextDueOn: string;
}

/**
 * Chores on the website (v1.2; FR-HOME-01; docs/06 §8.14), as on Android: each chore goes round
 * the members in turn. Whoever's turn it is marks it done or skips (to the end of the line).
 * Anyone living there adds, changes or removes a chore.
 */
function Chores({ me }: { me: Me }) {
  const { t } = useT();
  const { stay, load: loadStay, unreadable, living, canWrite } = useStayFor(me.id);
  const [chores, setChores] = useState<Chore[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirm();
  const day = useDay();
  const today = istToday();
  const window = { min: addDays(today, -1), max: addDays(today, CHORE_LIMITS.maxAheadDays) };

  const load = useCallback(async () => {
    const s = await loadStay();
    if (!s) return;
    const res = await fetchChores(s.id);
    if (res.ok) setChores(res.data.data);
    else setNotice({ tone: 'error', key: 'chores.error' });
  }, [loadStay]);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (work: () => Promise<{ ok: boolean; code?: string }>) => {
    if (busy) return false;
    setBusy(true);
    try {
      const res = await work();
      if (res.ok) setNotice(null);
      else if (res.code === 'chore.not_due' || res.code === 'chore.not_your_turn')
        setNotice({ tone: 'info', key: 'chores.moved' });
      else if (res.code === 'chore.too_many') setNotice({ tone: 'error', key: 'chores.tooMany' });
      else setNotice({ tone: 'error', key: 'chores.error' });
      await load();
      return res.ok;
    } finally {
      setBusy(false);
    }
  };

  const startDraft = (c?: Chore) => {
    const inRotation = c ? c.rotation.map((p) => p.userId) : living.map((m) => m.userId);
    const order = [
      ...inRotation,
      ...living.map((m) => m.userId).filter((u) => !inRotation.includes(u)),
    ];
    setDraft({
      id: c?.id ?? null,
      title: c?.title ?? '',
      recurrence: c?.recurrence ?? 'daily',
      members: order.flatMap((userId) => {
        const m = living.find((x) => x.userId === userId);
        return m ? [{ userId, displayName: m.displayName, on: inRotation.includes(userId) }] : [];
      }),
      nextDueOn: c && c.nextDueOn >= window.min ? c.nextDueOn : today,
    });
  };

  const save = async () => {
    if (!stay || !draft) return;
    const rotation = draft.members.filter((m) => m.on).map((m) => m.userId);
    const title = draft.title.trim();
    if (!title || !rotation.length) return setNotice({ tone: 'error', key: 'chores.invalid' });
    const body = { title, recurrence: draft.recurrence, rotation, nextDueOn: draft.nextDueOn };
    const ok = await run(() => (draft.id ? updateChore(draft.id, body) : addChore(stay.id, body)));
    if (ok) setDraft(null);
  };

  const remove = async (c: Chore) => {
    const yes = await confirm({
      title: t('chores.removeTitle'),
      body: t('chores.removeBody'),
      confirmLabel: t('chores.remove'),
    });
    if (yes) await run(() => removeChore(c.id));
  };

  const due = (c: Chore) =>
    c.nextDueOn < today
      ? t('chores.overdue', { date: day(c.nextDueOn) })
      : c.nextDueOn === today
        ? t('chores.dueToday')
        : t('chores.dueOn', { date: day(c.nextDueOn) });
  // One primary button a page (docs/06 §3.3): the first chore that is yours.
  const firstMine = chores?.find((x) => x.assignee.userId === me.id)?.id;

  return (
    <GharPage
      title={t('chores.title')}
      intro={t('chores.intro')}
      failed={unreadable ? () => void load() : undefined}
    >
      {dialog}
      {notice ? <Notice tone={notice.tone}>{t(notice.key)}</Notice> : null}
      {chores === null && !notice ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {chores && !draft && chores.length === 0 ? (
        <p data-testid="chores-none">{t('chores.none')}</p>
      ) : null}
      {chores && !draft ? (
        <ul className="cards-list">
          {chores.map((c) => {
            const mine = c.assignee.userId === me.id;
            return (
              <li key={c.id} className="panel" data-testid={`chore-${c.title}`}>
                <div className="panel-head">
                  <h2 className="h3">{c.title}</h2>
                  <span className="muted small">{t(`chores.recurrences.${c.recurrence}`)}</span>
                </div>
                <p className={mine ? 'label mine' : 'label'} data-testid="chore-turn">
                  {mine
                    ? t('chores.yourTurn')
                    : t('chores.upNext', { name: c.assignee.displayName })}{' '}
                  · {due(c)}
                </p>
                {c.rotation.length > 1 ? (
                  <p className="muted small">
                    {t('chores.then', {
                      names: c.rotation
                        .slice(1)
                        .map((p) => p.displayName)
                        .join(', '),
                    })}
                  </p>
                ) : null}
                {c.last ? (
                  <p className="muted small">
                    {t(c.last.skipped ? 'chores.lastSkipped' : 'chores.lastDone', {
                      name: c.last.displayName,
                      date: day(c.last.dueOn),
                    })}
                  </p>
                ) : null}
                {mine && canWrite ? (
                  <div className="actions">
                    <Button
                      variant={firstMine === c.id ? 'primary' : 'secondary'}
                      busy={busy}
                      onClick={() => void run(() => choreTurn(c.id, 'complete', c.nextDueOn))}
                      testId="chore-done"
                    >
                      {t('chores.done')}
                    </Button>
                    {c.rotation.length > 1 ? (
                      <Button
                        variant="secondary"
                        busy={busy}
                        onClick={() => void run(() => choreTurn(c.id, 'skip', c.nextDueOn))}
                        testId="chore-skip"
                      >
                        {t('chores.skip')}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {canWrite ? (
                  <div className="actions">
                    <button
                      type="button"
                      className="link"
                      onClick={() => startDraft(c)}
                      data-testid="chore-edit"
                    >
                      {t('chores.edit')}
                      <span className="visually-hidden">: {c.title}</span>
                    </button>
                    <button
                      type="button"
                      className="link muted"
                      onClick={() => void remove(c)}
                      data-testid="chore-remove"
                    >
                      {t('chores.remove')}
                      <span className="visually-hidden">: {c.title}</span>
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {chores && !draft && canWrite ? (
        <Button variant="secondary" onClick={() => startDraft()} testId="chore-add">
          {t('chores.add')}
        </Button>
      ) : null}
      {draft ? (
        <form
          className="stack panel"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          data-testid="chore-form"
        >
          <TextField
            label={t('chores.choreTitle')}
            value={draft.title}
            onChange={(v) => setDraft((d) => ({ ...d!, title: v }))}
            maxLength={CHORE_LIMITS.titleMaxChars}
            placeholder={t('chores.titlePlaceholder')}
            testId="chore-title"
          />
          <RadioChips
            legend={t('chores.recurrence')}
            options={ChoreRecurrence.options.map((r) => ({
              value: r,
              label: t(`chores.recurrences.${r}`),
            }))}
            value={draft.recurrence}
            onChange={(r) => setDraft((d) => ({ ...d!, recurrence: r }))}
          />
          <fieldset className="group">
            <legend>{t('chores.rotation')}</legend>
            <div className="chips">
              {draft.members.map((m) => (
                <label key={m.userId} className="chip">
                  <input
                    type="checkbox"
                    checked={m.on}
                    onChange={() =>
                      setDraft((d) => ({
                        ...d!,
                        members: m.on
                          ? d!.members.map((x) => (x.userId === m.userId ? { ...x, on: false } : x))
                          : // Added back: their turn comes last.
                            [
                              ...d!.members.filter((x) => x.userId !== m.userId),
                              { ...m, on: true },
                            ],
                      }))
                    }
                  />
                  <span>{m.displayName}</span>
                </label>
              ))}
            </div>
            <p className="muted small">{t('chores.rotationHint')}</p>
          </fieldset>
          <DayStepper
            label={t('chores.firstDue')}
            day={draft.nextDueOn}
            window={window}
            onChange={(d) => setDraft((x) => ({ ...x!, nextDueOn: d }))}
          />
          <div className="actions">
            <Button type="submit" busy={busy} testId="chore-save">
              {t('chores.save')}
            </Button>
            <Button variant="secondary" onClick={() => setDraft(null)}>
              {t('chores.cancel')}
            </Button>
          </div>
        </form>
      ) : null}
    </GharPage>
  );
}
