'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { adminApi, problemTitle } from '../lib/client/api';
import { toSignIn } from '../lib/client/auth';

export type Load<T> =
  | { kind: 'loading' }
  | { kind: 'ok'; data: T }
  | { kind: 'missing' }
  | { kind: 'error'; message: string; retry: () => void };

/** GETs an admin path; `reload` fetches it again (after an action). */
export function useLoad<T>(path: string): { state: Load<T>; reload: () => void } {
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  const [state, setState] = useState<Load<T>>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    adminApi<T>(path)
      .then((r) => {
        if (!live) return;
        if (r.status === 401) return toSignIn();
        if (r.status === 200) setState({ kind: 'ok', data: r.body });
        else if (r.status === 404) setState({ kind: 'missing' });
        else setState({ kind: 'error', message: problemTitle(r.body), retry: reload });
      })
      .catch(
        () =>
          live && setState({ kind: 'error', message: 'No connection. Try again.', retry: reload }),
      );
    return () => {
      live = false;
    };
  }, [path, n, reload]);
  return { state, reload };
}

/** Loading, not found and error states around a loaded value. */
export function Loaded<T>({
  state,
  children,
}: {
  state: Load<T>;
  children: (data: T) => ReactNode;
}) {
  if (state.kind === 'loading') return <p className="muted">Loading…</p>;
  if (state.kind === 'missing')
    return (
      <>
        <h1>Not found</h1>
        <p className="muted">It does not exist, or it has been deleted.</p>
      </>
    );
  if (state.kind === 'error')
    return (
      <div className="stack">
        <p role="alert" className="error">
          {state.message}
        </p>
        <button type="button" className="secondary" onClick={state.retry}>
          Try again
        </button>
      </div>
    );
  return <>{children(state.data)}</>;
}

/** Dates and times as staff in India read them. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    // The year only when it is not this one.
    ...(yearOf(iso) === yearOf(new Date().toISOString()) ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}
const yearOf = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric' });

/** A date without a time ("2026-12-25"), as "25 Dec 2026". */
export function day(isoDate: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${isoDate}T00:00:00Z`));
}

export function MemberLink({
  member,
}: {
  member: { id: string; displayName: string; deleted: boolean } | null;
}) {
  if (!member) return <span className="muted">—</span>;
  return (
    <Link href={`/users/${member.id}`}>
      {member.displayName || 'Member'}
      {member.deleted ? ' (deleted)' : ''}
    </Link>
  );
}

/**
 * Every action needs a reason (FR-ADM-03): a reason box, any extra fields, and a submit button.
 * `submit` returns null on success, or the error to show.
 */
export function ReasonForm({
  label,
  reasonLabel = 'Reason (recorded with the action)',
  submit,
  children,
  danger = false,
  testId,
}: {
  label: string;
  /** The reason box's own label, when a card has more than one form. */
  reasonLabel?: string;
  submit: (reason: string) => Promise<string | null>;
  children?: ReactNode;
  danger?: boolean;
  testId?: string;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(e: FormEvent) {
    e.preventDefault();
    if (reason.trim().length < 3) return setError('Write the reason (at least 3 characters).');
    setBusy(true);
    setError(null);
    const err = await submit(reason.trim());
    setBusy(false);
    if (err) setError(err);
    else setReason('');
  }
  return (
    <form onSubmit={go} className="stack reason" data-testid={testId}>
      {children}
      <label>
        {reasonLabel}
        <textarea
          value={reason}
          maxLength={500}
          rows={2}
          onChange={(e) => setReason(e.target.value)}
          data-testid={testId ? `${testId}-reason` : undefined}
        />
      </label>
      <button type="submit" className={danger ? 'danger' : 'primary'} disabled={busy}>
        {label}
      </button>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </form>
  );
}

/** POSTs an admin action; null on success, else the error to show. */
export async function act(
  path: string,
  body: unknown,
  method: 'POST' | 'PUT' = 'POST',
): Promise<string | null> {
  try {
    const r = await adminApi(path, { method, body });
    if (r.status === 401) {
      toSignIn();
      return 'Your session ended. Sign in again.';
    }
    return r.status >= 200 && r.status < 300 ? null : problemTitle(r.body);
  } catch {
    return 'No connection. Try again.';
  }
}

const ICONS: Record<string, ReactNode> = {
  flag: (
    <>
      <path d="M5 21V4" />
      <path d="M5 4h11l-2 4 2 4H5" />
    </>
  ),
  home: (
    <>
      <path d="M3 11l9-7 9 7" />
      <path d="M5 10v10h14V10" />
    </>
  ),
  shield: (
    <>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  scale: (
    <>
      <path d="M12 3v18M5 21h14M6 7h12" />
      <path d="M6 7l-3 6a3 3 0 0 0 6 0zM18 7l-3 6a3 3 0 0 0 6 0z" />
    </>
  ),
  idCard: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="9" cy="12" r="2.5" />
      <path d="M14 10h4M14 14h4" />
    </>
  ),
  list: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" />,
  check: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M8 12l3 3 5-6" />
    </>
  ),
};

/** A line icon (24 × 24, currentColor), hidden from screen readers. */
export function Icon({ name, size = 24 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}

/** The top of every page: title, what the page is for, an optional count and actions. */
export function PageHeader({
  title,
  description,
  count,
  children,
}: {
  title: string;
  description?: ReactNode;
  count?: number;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        <h1>
          {title}
          {count !== undefined && (
            <span className="count" aria-label={`${count} shown`}>
              {count}
            </span>
          )}
        </h1>
        {description && <p className="muted">{description}</p>}
      </div>
      {children && <div className="page-header-actions">{children}</div>}
    </header>
  );
}

/** What an empty queue means, rather than a bare "nothing here". */
export function EmptyState({
  icon,
  title,
  children,
}: {
  icon: keyof typeof ICONS;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty" role="status">
      <span className="empty-icon">
        <Icon name={icon} size={28} />
      </span>
      <p className="empty-title">{title}</p>
      {children && <p className="muted small">{children}</p>}
    </div>
  );
}

/** Paging under a list: back to the newest, and older. */
export function Pager({
  older,
  onOlder,
  onNewest,
  atNewest,
}: {
  older: boolean;
  onOlder: () => void;
  onNewest: () => void;
  atNewest: boolean;
}) {
  if (!older && atNewest) return null;
  return (
    <nav className="pager" aria-label="Pages">
      <button type="button" className="secondary" onClick={onNewest} disabled={atNewest}>
        ← Newest
      </button>
      <button type="button" className="secondary" onClick={onOlder} disabled={!older}>
        Older →
      </button>
    </nav>
  );
}
