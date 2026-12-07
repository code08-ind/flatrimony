'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { adminApi, problemTitle } from '../lib/client/api';
import { toSignIn } from '../lib/client/auth';

export type Load<T> =
  | { kind: 'loading' }
  | { kind: 'ok'; data: T }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

/** GETs an admin path; `reload` fetches it again (after an action). */
export function useLoad<T>(path: string): { state: Load<T>; reload: () => void } {
  const [state, setState] = useState<Load<T>>({ kind: 'loading' });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    adminApi<T>(path)
      .then((r) => {
        if (!live) return;
        if (r.status === 401) return toSignIn();
        if (r.status === 200) setState({ kind: 'ok', data: r.body });
        else if (r.status === 404) setState({ kind: 'missing' });
        else setState({ kind: 'error', message: problemTitle(r.body) });
      })
      .catch(() => live && setState({ kind: 'error', message: 'No connection. Try again.' }));
    return () => {
      live = false;
    };
  }, [path, n]);
  return { state, reload: useCallback(() => setN((x) => x + 1), []) };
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
  if (state.kind === 'missing') return <p className="muted">Not found.</p>;
  if (state.kind === 'error')
    return (
      <p role="alert" className="error">
        {state.message}
      </p>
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
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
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
