'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { stepClock } from '@flatrimony/client';
import { formatDate, formatTime, formatTimeOfDay, type MessageKey } from '@flatrimony/i18n';
import {
  NOTIFICATION_CATEGORIES,
  type Notification,
  type NotificationCategory,
  type NotificationSettings,
} from '@flatrimony/shared';
import { useT } from '../lib/client/app-context';
import {
  fetchNotifications,
  fetchSettings,
  markRead,
  saveSettings,
  sendAppeal,
  webRouteFor,
} from '../lib/client/notifications';
import { MemberShell, useUnread } from './member/MemberShell';
import { Button, Notice } from './ui';

/** The moderation action an account notice is about, when the member can appeal it. */
function appealableAction(n: Notification): string | null {
  if (!n.type.startsWith('account.') || n.type === 'account.export_ready') return null;
  const id = n.params.actionId;
  return typeof id === 'string' ? id : null;
}

export function NotificationsScreen() {
  return <MemberShell>{() => <Inbox />}</MemberShell>;
}

/**
 * The notification centre on the website (T5.7; FR-NOTIF-02), as on Android: newest first, unread
 * marked, open one (and mark it read), "Mark all as read", older ones on request. Wording comes
 * from each notification's key, never from message content (FR-NOTIF-04).
 */
function Inbox() {
  const { t, locale } = useT();
  const router = useRouter();
  const unread = useUnread();
  const [items, setItems] = useState<Notification[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetchNotifications();
    setLoading(false);
    if (!r.ok) return setError(true);
    setError(false);
    setItems(r.data.data);
    setCursor(r.data.nextCursor);
    unread.set(r.data.unreadCount);
  }, [unread]);
  useEffect(() => {
    void load();
  }, [load]);

  const more = async () => {
    if (!cursor || loading) return;
    setLoading(true);
    const r = await fetchNotifications(cursor);
    setLoading(false);
    if (!r.ok) return setError(true);
    setItems((list) => [...(list ?? []), ...r.data.data]);
    setCursor(r.data.nextCursor);
  };

  const open = async (n: Notification) => {
    if (!n.readAt) {
      setItems((list) =>
        (list ?? []).map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)),
      );
      const r = await markRead({ ids: [n.id] });
      if (r.ok) unread.set(r.data.count);
      else
        setItems((list) => (list ?? []).map((x) => (x.id === n.id ? { ...x, readAt: null } : x)));
    }
    const actionId = appealableAction(n);
    if (actionId) return router.push(`/${locale}/notifications/appeal?action=${actionId}`);
    const to = webRouteFor(n.deepLink, locale);
    if (to) router.push(to);
  };

  const markAll = async () => {
    const r = await markRead({ all: true });
    if (!r.ok) return setError(true);
    unread.set(r.data.count);
    const now = new Date().toISOString();
    setItems((list) => (list ?? []).map((x) => ({ ...x, readAt: x.readAt ?? now })));
  };

  const title = (n: Notification) => {
    try {
      return t(n.titleKey as MessageKey, n.params as Record<string, string | number>);
    } catch {
      return t('inbox.title');
    }
  };

  return (
    <div className="stack">
      <h1>{t('inbox.title')}</h1>
      <div className="share-bar">
        {unread.count > 0 ? (
          <button
            type="button"
            className="share-chip"
            onClick={() => void markAll()}
            data-testid="inbox-mark-all"
          >
            {t('inbox.markAll')}
          </button>
        ) : null}
        <Link
          className="share-chip"
          href={`/${locale}/notifications/settings`}
          data-testid="inbox-settings"
        >
          {t('inbox.settings')}
        </Link>
      </div>
      {error ? (
        <>
          <Notice tone="error">{t('inbox.error')}</Notice>
          <Button variant="secondary" onClick={() => void load()} testId="inbox-retry">
            {t('state.retry')}
          </Button>
        </>
      ) : null}
      {items === null && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {items?.length === 0 ? <p className="muted">{t('inbox.empty')}</p> : null}
      <ul className="rows" data-testid="inbox-list">
        {items?.map((n) => (
          <li key={n.id}>
            <button
              type="button"
              className={n.readAt ? 'row inbox-row' : 'row inbox-row inbox-unread'}
              onClick={() => void open(n)}
              data-testid={`inbox-${n.id}`}
            >
              <span className={n.readAt ? 'dot' : 'dot dot-on'} aria-hidden="true" />
              <span className="row-text">
                <span className={n.readAt ? undefined : 'strong'}>{title(n)}</span>
                {n.readAt ? null : (
                  <span className="visually-hidden">, {t('inbox.unreadDot')}</span>
                )}
                <span className="muted small">
                  {`${formatDate(n.createdAt, locale)}, ${formatTime(n.createdAt, locale)}`}
                </span>
                {appealableAction(n) ? (
                  <span className="edit-link">{t('appeal.action')}</span>
                ) : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {cursor ? (
        <Button variant="secondary" busy={loading} onClick={() => void more()} testId="inbox-more">
          {t('inbox.loadMore')}
        </Button>
      ) : null}
    </div>
  );
}

export function NotificationSettingsScreen() {
  return <MemberShell>{() => <SettingsForm />}</MemberShell>;
}

/**
 * Notification settings (T5.7; FR-NOTIF-03), as on Android: a switch per category, safety always on,
 * and quiet hours in 30-minute steps; saved with one button. They decide what reaches the member's
 * phone; the website shows everything in the notification centre.
 */
function SettingsForm() {
  const { t, locale } = useT();
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'saved' | 'error' | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const load = useCallback(() => {
    setLoadFailed(false);
    void fetchSettings().then((r) => (r.ok ? setS(r.data) : setLoadFailed(true)));
  }, []);
  useEffect(() => load(), [load]);

  const change = (next: NotificationSettings) => {
    setS(next);
    setMessage(null);
  };
  const toggle = (c: NotificationCategory, on: boolean) =>
    s &&
    change({
      ...s,
      mutedCategories: on ? s.mutedCategories.filter((x) => x !== c) : [...s.mutedCategories, c],
    });
  const step = (which: 'quietStart' | 'quietEnd', minutes: number) => {
    if (!s) return;
    const value = stepClock(s[which], minutes);
    const other = which === 'quietStart' ? s.quietEnd : s.quietStart;
    change({ ...s, [which]: value === other ? stepClock(value, minutes) : value });
  };
  const save = async () => {
    if (!s || busy) return;
    setBusy(true);
    const r = await saveSettings(s);
    setBusy(false);
    if (r.ok) setS(r.data);
    setMessage(r.ok ? 'saved' : 'error');
  };
  const clock = (hhmm: string) => formatTimeOfDay(hhmm, locale);

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Link className="back-link" href={`/${locale}/notifications`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('notificationSettings.title')}</h1>
      <p className="muted">{t('notificationSettings.intro')}</p>
      <Notice tone="info">{t('web.member.notifyNote')}</Notice>
      {message ? (
        <Notice tone={message === 'saved' ? 'info' : 'error'}>
          {t(`notificationSettings.${message}`)}
        </Notice>
      ) : null}
      {loadFailed ? (
        <>
          <Notice tone="error">{t('inbox.error')}</Notice>
          <Button variant="secondary" onClick={load}>
            {t('state.retry')}
          </Button>
        </>
      ) : null}
      {!s && !loadFailed ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {s ? (
        <>
          <fieldset className="panel switches">
            <legend className="visually-hidden">{t('notificationSettings.title')}</legend>
            {NOTIFICATION_CATEGORIES.map((c) => (
              <label key={c} className="check switch-row">
                <span>{t(`notificationSettings.categories.${c}`)}</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={!s.mutedCategories.includes(c)}
                  onChange={(e) => toggle(c, e.target.checked)}
                  data-testid={`notify-${c}`}
                />
              </label>
            ))}
            <label className="check switch-row">
              <span>
                {t('notificationSettings.safety')}
                <span className="muted small block">{t('notificationSettings.safetyNote')}</span>
              </span>
              <input type="checkbox" role="switch" checked disabled readOnly />
            </label>
          </fieldset>
          <fieldset className="panel switches">
            <legend className="visually-hidden">{t('notificationSettings.quietHours')}</legend>
            <label className="check switch-row">
              <strong>{t('notificationSettings.quietHours')}</strong>
              <input
                type="checkbox"
                role="switch"
                checked={s.quietHours}
                onChange={(e) => change({ ...s, quietHours: e.target.checked })}
                data-testid="notify-quiet"
              />
            </label>
            {s.quietHours ? (
              <>
                <p className="muted small">
                  {t('notificationSettings.quietNote', {
                    start: clock(s.quietStart),
                    end: clock(s.quietEnd),
                  })}
                </p>
                {(['quietStart', 'quietEnd'] as const).map((which) => {
                  const label = t(
                    which === 'quietStart'
                      ? 'notificationSettings.from'
                      : 'notificationSettings.until',
                  );
                  return (
                    <div key={which} className="stepper">
                      <span className="stepper-label">{label}</span>
                      <div className="stepper-controls">
                        <button
                          type="button"
                          aria-label={t('notificationSettings.earlier', { label })}
                          onClick={() => step(which, -30)}
                          data-testid={`${which}-earlier`}
                        >
                          <span aria-hidden="true">−</span>
                        </button>
                        <output aria-live="polite" data-testid={`${which}-value`}>
                          {clock(s[which])}
                        </output>
                        <button
                          type="button"
                          aria-label={t('notificationSettings.later', { label })}
                          onClick={() => step(which, 30)}
                          data-testid={`${which}-later`}
                        >
                          <span aria-hidden="true">+</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </>
            ) : null}
          </fieldset>
          <Button type="submit" busy={busy} testId="notification-settings-save">
            {t('notificationSettings.save')}
          </Button>
        </>
      ) : null}
    </form>
  );
}

export function AppealScreen() {
  return (
    <MemberShell>
      {() => (
        <Suspense>
          <Appeal />
        </Suspense>
      )}
    </MemberShell>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Appeal a decision on the member's own account, once (PRD §9.4). */
function Appeal() {
  const { t, locale } = useT();
  const actionId = useSearchParams().get('action') ?? '';
  const valid = UUID.test(actionId);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [outcome, setOutcome] = useState<{ tone: 'error' | 'info'; key: MessageKey } | null>(
    valid ? null : { tone: 'error', key: 'appeal.gone' },
  );
  const send = async () => {
    if (!valid || busy) return;
    if (!message.trim()) return setOutcome({ tone: 'error', key: 'appeal.tooShort' });
    setBusy(true);
    const r = await sendAppeal(actionId, message.trim());
    setBusy(false);
    if (r.ok) {
      setDone(true);
      return setOutcome({ tone: 'info', key: 'appeal.sent' });
    }
    if (r.status === 409 || r.status === 404) {
      setDone(true);
      return setOutcome(
        r.status === 409
          ? { tone: 'info', key: 'appeal.already' }
          : { tone: 'error', key: 'appeal.gone' },
      );
    }
    setOutcome({ tone: 'error', key: 'appeal.error' });
  };
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Link className="back-link" href={`/${locale}/notifications`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('appeal.title')}</h1>
      <p className="muted">{t('appeal.intro')}</p>
      {!done && valid ? (
        <>
          <label className="field">
            <span>{t('appeal.message')}</span>
            <textarea
              rows={5}
              maxLength={1000}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                if (outcome?.key === 'appeal.tooShort') setOutcome(null);
              }}
              data-testid="appeal-message"
            />
          </label>
          <Button type="submit" busy={busy} testId="appeal-send">
            {t('appeal.send')}
          </Button>
        </>
      ) : null}
      {outcome ? <Notice tone={outcome.tone}>{t(outcome.key)}</Notice> : null}
    </form>
  );
}
