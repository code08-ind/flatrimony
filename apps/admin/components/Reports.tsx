'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { z } from 'zod';
import type { AdminReportDetail, AdminReportQueue } from '@flatrimony/shared';
import {
  act,
  EmptyState,
  Loaded,
  MemberLink,
  PageHeader,
  Pager,
  ReasonForm,
  useLoad,
  when,
} from './ui';
import { useStaff } from './context';

type Queue = z.infer<typeof AdminReportQueue>;
type Detail = z.infer<typeof AdminReportDetail>;

export const REASONS: Record<string, string> = {
  harassment: 'Harassment',
  threat_safety: 'Threat to safety',
  scam_payment: 'Scam or payment',
  broker: 'Broker',
  sexual_content: 'Sexual content',
  fake_profile: 'Fake profile',
  discrimination: 'Discrimination',
  spam: 'Spam',
  other: 'Other',
};

/** The report queue (FR-ADM-02, 05): priority first, oldest first; J/K move, Enter opens. */
export function ReportQueue() {
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const [priority, setPriority] = useState<string>('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const router = useRouter();
  const q = new URLSearchParams({
    status,
    ...(priority ? { priority } : {}),
    ...(cursor ? { cursor } : {}),
  });
  const { state, reload } = useLoad<Queue>(`/reports?${q.toString()}`);
  const rows = useMemo(() => (state.kind === 'ok' ? state.data.data : []), [state]);
  const [deciding, setDeciding] = useState<Queue['data'][number] | null>(null);
  // Keyboard moves and decisions take focus to the highlighted row (roving focus); a mouse user
  // reading the page keeps theirs.
  const focusRow = useRef(false);

  // After a decision the list reloads without that report: the same position is the next one.
  useEffect(() => {
    if (rows.length > 0 && selected > rows.length - 1) setSelected(rows.length - 1);
  }, [rows, selected]);

  // The highlighted row stays on screen, and has the focus after a keyboard move.
  useEffect(() => {
    const row = document.querySelector<HTMLElement>(
      '[data-testid="report-queue"] tr[aria-selected="true"]',
    );
    row?.scrollIntoView({ block: 'nearest' });
    if (row && focusRow.current) {
      focusRow.current = false;
      row.focus();
    }
  }, [selected, rows]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
        return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest('a, button, input, select, textarea, [contenteditable]')) return;
      if (deciding) return;
      if (e.key === 'j' || e.key === 'k') {
        focusRow.current = true;
        setSelected((i) => (e.key === 'j' ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)));
      }
      if (e.key === 'Enter' && rows[selected]) router.push(`/reports/${rows[selected]!.id}`);
      // A: decide the highlighted report here, with a reason (docs/06 §8.15).
      if (e.key === 'a' && status === 'open' && rows[selected]) {
        e.preventDefault();
        setDeciding(rows[selected]!);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rows, selected, router, deciding, status]);

  return (
    <>
      <PageHeader
        title="Reports"
        description="Safety reports (priority 1) are due within 2 hours, counted from 9 AM to 11 PM IST; others within 24 hours."
        {...(state.kind === 'ok' ? { count: rows.length } : {})}
      />
      <div className="filters">
        <label>
          Status
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as 'open' | 'closed');
              setCursor(null);
              setSelected(0);
            }}
          >
            <option value="open">Open</option>
            <option value="closed">Decided</option>
          </select>
        </label>
        <label>
          Priority
          <select
            value={priority}
            onChange={(e) => {
              setPriority(e.target.value);
              setCursor(null);
              setSelected(0);
            }}
          >
            <option value="">All</option>
            <option value="1">1 (safety, 2 h)</option>
            <option value="2">2</option>
            <option value="3">3</option>
          </select>
        </label>
        <span className="muted small hint">
          J/K to move, Enter to open{status === 'open' ? ', A to decide' : ''}
        </span>
      </div>
      <Loaded state={state}>
        {(data) =>
          data.data.length === 0 ? (
            <EmptyState
              icon="flag"
              title={status === 'open' ? 'No open reports' : 'No decided reports'}
            >
              {status === 'open'
                ? 'When a member reports a profile, listing or message, or flags a Passport item, it appears here, safety reports first.'
                : 'Reports you or other staff decide are kept here with their outcome.'}
            </EmptyState>
          ) : (
            <>
              <div className="table-scroll" tabIndex={0} role="region" aria-label="Table">
                <table className="queue" data-testid="report-queue">
                  <thead>
                    <tr>
                      <th>Priority</th>
                      <th>Reason</th>
                      <th>About</th>
                      <th>Reported by</th>
                      <th>Made</th>
                      <th>Due</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.data.map((r, i) => (
                      <tr
                        key={r.id}
                        aria-selected={i === selected}
                        tabIndex={i === selected ? 0 : -1}
                        onFocus={(e) => e.target === e.currentTarget && setSelected(i)}
                        className={r.overdue ? 'overdue' : ''}
                        data-testid={`report-row-${r.id}`}
                      >
                        <td>
                          <span className={`prio prio-${r.priority}`}>P{r.priority}</span>
                        </td>
                        <td>
                          <Link href={`/reports/${r.id}`}>{REASONS[r.reason] ?? r.reason}</Link>{' '}
                          <span className="muted small">({r.targetType})</span>
                        </td>
                        <td>
                          <MemberLink member={r.target} />
                        </td>
                        <td>
                          <MemberLink member={r.reporter} />
                        </td>
                        <td className="when">{when(r.createdAt)}</td>
                        <td className="when">
                          {when(r.dueAt)}
                          {r.overdue ? <strong className="tag danger"> overdue</strong> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager
                older={!!data.page.nextCursor}
                atNewest={!cursor}
                onNewest={() => {
                  setCursor(null);
                  setSelected(0);
                }}
                onOlder={() => {
                  setCursor(data.page.nextCursor);
                  setSelected(0);
                }}
              />
            </>
          )
        }
      </Loaded>
      {deciding && (
        <DecisionDialog
          report={deciding}
          onClose={(decided) => {
            setDeciding(null);
            focusRow.current = true;
            if (decided) reload();
          }}
        />
      )}
    </>
  );
}

/** The A shortcut's dialog: the same decision as the report page, then back to the queue. */
function DecisionDialog({
  report,
  onClose,
}: {
  report: Queue['data'][number];
  onClose: (decided: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="decide-dialog"
      aria-labelledby="decide-dialog-title"
      data-testid="decide-dialog"
      onClose={() => onClose(false)}
    >
      <h2 id="decide-dialog-title">
        Decide: {REASONS[report.reason] ?? report.reason} · P{report.priority}
      </h2>
      <p className="muted small">
        About {report.target?.displayName ?? 'a deleted member'} ({report.targetType}).{' '}
        <Link href={`/reports/${report.id}`}>Open the report</Link> to read the chat first.
      </p>
      <DecisionForm
        reportId={report.id}
        testId="quick-decide"
        onDecided={() => {
          // Closed by hand so onClose (the dialog's own close event) does not run as a cancel.
          const dialog = ref.current;
          if (dialog) dialog.onclose = null;
          dialog?.close();
          onClose(true);
        }}
      />
      <button type="button" className="secondary" onClick={() => ref.current?.close()}>
        Cancel
      </button>
    </dialog>
  );
}

const ACTIONS = [
  { value: 'dismiss', label: 'Dismiss (no action)' },
  { value: 'warn', label: 'Warn the member' },
  { value: 'remove_content', label: 'Remove the message, listing or Passport item' },
  { value: 'suspend', label: 'Suspend' },
  { value: 'ban', label: 'Ban (admin)' },
] as const;

/** One report: what was said, the chat around it, the member's history, and the decision. */
export function ReportView({ id }: { id: string }) {
  const { state, reload } = useLoad<Detail>(`/reports/${id}`);
  return (
    <Loaded state={state}>
      {(d) => {
        const r = d.report;
        const open = r.status === 'open' || r.status === 'in_review';
        return (
          <>
            <p className="back">
              <Link href="/reports">← Reports</Link>
            </p>
            <h1>
              {REASONS[r.reason] ?? r.reason} · P{r.priority}
            </h1>
            <dl className="facts">
              <dt>About</dt>
              <dd>
                <MemberLink member={r.target} /> <span className="muted">({r.targetType})</span>
              </dd>
              <dt>Reported by</dt>
              <dd>
                <MemberLink member={r.reporter} />
              </dd>
              <dt>Made</dt>
              <dd>{when(r.createdAt)}</dd>
              <dt>Due</dt>
              <dd>
                {when(r.dueAt)} {r.overdue && <strong className="tag danger">overdue</strong>}
              </dd>
              <dt>Status</dt>
              <dd data-testid="report-status">{r.status}</dd>
              <dt>Other reports about them</dt>
              <dd>{d.otherReports}</dd>
            </dl>
            {r.details && (
              <section className="card">
                <h2>What the reporter wrote</h2>
                <p className="quote">{r.details}</p>
              </section>
            )}
            {d.listing && (
              <section className="card">
                <h2>Listing</h2>
                <p>
                  {d.listing.title} <span className="muted">({d.listing.status})</span>
                </p>
              </section>
            )}
            {d.passportItem && (
              <section className="card" data-testid="report-passport-item">
                <h2>
                  Flagged Passport {d.passportItem.kind === 'reference' ? 'reference' : 'habit'}
                </h2>
                <p className="quote">{d.passportItem.text}</p>
                <p className="muted small">
                  {d.passportItem.removed
                    ? 'Removed from the Passport.'
                    : 'Shown on the Passport. The person it is about flagged it as unfair; the reported member wrote it.'}
                </p>
              </section>
            )}
            {d.messages.length > 0 && (
              <section className="card">
                <h2>{d.homeChat ? 'The home chat around it' : 'The chat around it'}</h2>
                <ol className="chat" data-testid="report-chat">
                  {d.messages.map((m) => (
                    <li key={m.id} className={m.reported ? 'reported' : ''}>
                      <span className="muted small">
                        {d.homeChat && m.senderName ? `${m.senderName}, ` : ''}
                        {m.senderId === r.target?.id ? 'reported member' : 'other member'} ·{' '}
                        {when(m.createdAt)}
                        {m.deleted ? ' · deleted' : ''}
                        {m.reported ? ' · reported' : ''}
                      </span>
                      {m.imageUrl ? (
                        // A photo sent in the chat (FR-CHAT-02), through a 1-hour signed link.
                        <img
                          src={m.imageUrl}
                          alt={m.deleted ? 'Removed photo' : 'Photo sent in the chat'}
                          className="chat-photo"
                          data-testid="report-chat-photo"
                        />
                      ) : (
                        <p>{m.body ?? <em className="muted">({m.kind})</em>}</p>
                      )}
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {open ? (
              <section className="card">
                <h2>Decision</h2>
                <DecisionForm reportId={id} testId="decide" onDecided={reload} />
              </section>
            ) : (
              <section className="card">
                <h2>Decided</h2>
                <p>
                  {r.action} on {when(r.resolvedAt)}: {r.resolutionNote}
                </p>
              </section>
            )}
            <section className="card">
              <h2>Actions on this member</h2>
              <ActionList actions={d.actions} />
            </section>
          </>
        );
      }}
    </Loaded>
  );
}

/** The decision on one report: an action (ban for admins only) and the reason recorded with it. */
function DecisionForm({
  reportId,
  testId,
  onDecided,
}: {
  reportId: string;
  testId: string;
  onDecided: () => void;
}) {
  const staff = useStaff();
  const [action, setAction] = useState<(typeof ACTIONS)[number]['value']>('dismiss');
  const [days, setDays] = useState(7);
  return (
    <ReasonForm
      testId={testId}
      label="Record the decision"
      danger={action === 'ban' || action === 'suspend'}
      submit={async (reason) => {
        const err = await act(`/reports/${reportId}/decision`, {
          action,
          reason,
          ...(action === 'suspend' ? { suspendDays: days } : {}),
        });
        if (!err) onDecided();
        return err;
      }}
    >
      <label>
        Action
        <select
          value={action}
          onChange={(e) => setAction(e.target.value as typeof action)}
          data-testid={`${testId}-action`}
        >
          {ACTIONS.filter((a) => a.value !== 'ban' || staff.role === 'admin').map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      {action === 'suspend' && (
        <label>
          Days (1–30)
          <input
            type="number"
            min={1}
            max={30}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          />
        </label>
      )}
    </ReasonForm>
  );
}

export function ActionList({ actions }: { actions: Detail['actions'] }) {
  if (actions.length === 0) return <p className="muted">None.</p>;
  return (
    <ul className="plain">
      {actions.map((a) => (
        <li key={a.id}>
          <strong>{a.action}</strong> by {a.actorRole} · {when(a.createdAt)}
          {a.expiresAt ? ` · until ${when(a.expiresAt)}` : ''} — {a.reason}
        </li>
      ))}
    </ul>
  );
}
