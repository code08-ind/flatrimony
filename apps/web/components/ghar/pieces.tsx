'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { dayAsDate, stepDay } from '@flatrimony/client';
import { formatDate } from '@flatrimony/i18n';
import type { Stay } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { refreshStay, STAY_UNREADABLE } from '../../lib/client/stay';
import { ConfirmDialog } from '../listing/pieces';
import { Button, Notice, Stepper } from '../ui';

/** A Ghar page: back to Ghar (or another page), the title and its explanation. */
export function GharPage({
  title,
  intro,
  back = 'ghar',
  failed,
  children,
}: {
  title: string;
  intro?: string;
  /** The page "Back" goes to, under /{locale}/. */
  back?: string;
  /** Set when the stay could not be read: the page says so and offers this retry instead. */
  failed?: () => void;
  children: ReactNode;
}) {
  const { t, locale } = useT();
  return (
    <div className="stack ghar">
      <Link className="back-link" href={`/${locale}/${back}`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{title}</h1>
      {intro ? <p className="muted">{intro}</p> : null}
      {failed ? <StayUnreadable onRetry={failed} /> : children}
    </div>
  );
}

/** The stay could not be read: said plainly, never shown as "no stay". */
export function StayUnreadable({ onRetry }: { onRetry: () => void }) {
  const { t } = useT();
  return (
    <div className="stack" data-testid="stay-unreadable">
      <Notice tone="error">{t('stay.error.network')}</Notice>
      <Button variant="secondary" onClick={onRetry} testId="stay-retry">
        {t('state.retry')}
      </Button>
    </div>
  );
}

/**
 * The member's stay for a Ghar page, read when the page opens: undefined while loading, null when
 * there is none. `unreadable`: the read failed (the page offers a retry rather than "no stay").
 * `canWrite`: the stay is active and the member still lives there.
 */
export function useStayFor(meId: string) {
  const [stay, setStay] = useState<Stay | null | undefined>(undefined);
  const [unreadable, setUnreadable] = useState(false);
  const load = useCallback(async () => {
    const s = await refreshStay();
    if (s === STAY_UNREADABLE) {
      setUnreadable(true);
      return undefined;
    }
    setUnreadable(false);
    setStay(s);
    return s;
  }, []);
  const living = stay?.members.filter((m) => !m.leftOn) ?? [];
  const canWrite = stay?.status === 'active' && living.some((m) => m.userId === meId);
  // Only before anything was read: a later failed re-read keeps the page (and any draft) showing.
  return { stay, setStay, load, unreadable: unreadable && stay === undefined, living, canWrite };
}

/** Runs `effect` once when the page opens (the Android app's useFocusEffect). */
export function useOnOpen(effect: () => void) {
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    effect();
  }, [effect]);
}

type Ask = { title: string; body: string; confirmLabel: string };

/**
 * "Are you sure?" as a promise, like the Android app's confirmAction: render `dialog` once, then
 * `await confirm({...})` answers true or false.
 */
export function useConfirm() {
  const { t } = useT();
  const [ask, setAsk] = useState<(Ask & { resolve: (yes: boolean) => void }) | null>(null);
  const confirm = useCallback(
    (a: Ask) => new Promise<boolean>((resolve) => setAsk({ ...a, resolve })),
    [],
  );
  const answer = (yes: boolean) => {
    ask?.resolve(yes);
    setAsk(null);
  };
  const dialog = (
    <ConfirmDialog
      open={!!ask}
      title={ask?.title ?? ''}
      body={ask?.body ?? ''}
      confirmLabel={ask?.confirmLabel ?? ''}
      cancelLabel={t('common.cancel')}
      onConfirm={() => answer(true)}
      onCancel={() => answer(false)}
    />
  );
  return { confirm, dialog };
}

/** A day picked with − and + (stays, chores, bills), kept inside `window`. */
export function DayStepper({
  label,
  day,
  window,
  onChange,
}: {
  label: string;
  day: string;
  window: { min: string; max: string };
  onChange: (day: string) => void;
}) {
  const { t, locale } = useT();
  return (
    <Stepper
      label={label}
      value={formatDate(dayAsDate(day), locale)}
      onMinus={() => onChange(stepDay(day, -1, window))}
      onPlus={() => onChange(stepDay(day, 1, window))}
      minusLabel={t('stay.earlier')}
      plusLabel={t('stay.later')}
      canMinus={day > window.min}
      canPlus={day < window.max}
    />
  );
}

/** The day shown for a YYYY-MM-DD day. */
export function useDay() {
  const { locale } = useT();
  return (d: string) => formatDate(dayAsDate(d), locale);
}

/** A labelled text box (the Android app's label + TextInput). */
export function TextField({
  label,
  value,
  onChange,
  maxLength,
  placeholder,
  multiline = false,
  inputMode,
  testId,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength?: number;
  placeholder?: string;
  multiline?: boolean;
  inputMode?: 'decimal' | 'numeric' | 'email' | 'text';
  testId?: string;
  hint?: string;
}) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {multiline ? (
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={maxLength}
          placeholder={placeholder}
          rows={3}
          data-testid={testId}
        />
      ) : (
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={maxLength}
          placeholder={placeholder}
          inputMode={inputMode}
          autoComplete="off"
          data-testid={testId}
        />
      )}
      {hint ? <span className="muted small">{hint}</span> : null}
    </label>
  );
}
