'use client';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import type {
  AdminConfigList,
  AdminMetrics,
  AuditLogPage,
  ReviewAccountList,
} from '@flatrimony/shared';
import { useStaff } from './context';
import { act, EmptyState, Icon, Loaded, PageHeader, Pager, ReasonForm, useLoad, when } from './ui';
import { ScenarioQuestions } from './Scenarios';
import { Products } from './Payments';
import { SETTINGS } from './labels';

/** The dashboard (FR-ADM-06): what needs attention now, and the last 14 days. */
export function Dashboard() {
  const { state } = useLoad<z.infer<typeof AdminMetrics>>('/metrics/daily?days=14');
  return (
    <>
      <PageHeader
        title="Dashboard"
        description="What needs attention now, and the last 14 days in India time."
      />
      <Loaded state={state}>
        {(m) => (
          <>
            <ul className="tiles" data-testid="now">
              <li className="card tile">
                <span className="tile-icon tone-purple">
                  <Icon name="flag" />
                </span>
                <Link href="/reports">Open reports</Link>
                <strong>{m.now.openReports}</strong>
                {m.now.overdueReports > 0 ? (
                  <span className="tag danger">{m.now.overdueReports} overdue</span>
                ) : (
                  <span className="muted small">None overdue</span>
                )}
              </li>
              <li className="card tile">
                <span className="tile-icon tone-green">
                  <Icon name="idCard" />
                </span>
                <Link href="/photos">Photos to check</Link>
                <strong>{m.now.photosWaiting}</strong>
                <span className="muted small">Hidden until approved</span>
              </li>
              <li className="card tile">
                <span className="tile-icon tone-amber">
                  <Icon name="shield" />
                </span>
                <Link href="/brokers">Accounts on hold</Link>
                <strong>{m.now.accountsOnHold}</strong>
                <span className="muted small">Paused for broker risk</span>
              </li>
              <li className="card tile">
                <span className="tile-icon tone-blue">
                  <Icon name="scale" />
                </span>
                <Link href="/appeals">Open appeals</Link>
                <strong>{m.now.openAppeals}</strong>
                <span className="muted small">Waiting for a decision</span>
              </li>
              <li className="card tile">
                <span className="tile-icon tone-green">
                  <Icon name="home" />
                </span>
                <span>Active listings</span>
                <strong>{m.now.activeListings}</strong>
                <span className="muted small">Live in Discover</span>
              </li>
            </ul>
            <h2 className="section-title">Last 14 days</h2>
            <ul className="totals">
              {(
                [
                  ['signups', 'Sign-ups'],
                  ['verifications', 'Verifications'],
                  ['matches', 'Matches'],
                  ['reports', 'Reports'],
                  ['listingsPublished', 'Listings published'],
                ] as const
              ).map(([k, label]) => (
                <li key={k}>
                  <span className="muted small">{label}</span>
                  <strong>{m.days.reduce((n, d) => n + d[k], 0)}</strong>
                </li>
              ))}
            </ul>
            <div className="table-scroll" tabIndex={0} role="region" aria-label="Table">
              <table className="queue days">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Sign-ups</th>
                    <th>Verifications</th>
                    <th>Matches</th>
                    <th>Reports</th>
                    <th>Listings published</th>
                  </tr>
                </thead>
                <tbody>
                  {[...m.days].reverse().map((d) => (
                    <tr key={d.day}>
                      <td className="when">{dayLabel(d.day)}</td>
                      {(
                        [
                          d.signups,
                          d.verifications,
                          d.matches,
                          d.reports,
                          d.listingsPublished,
                        ] as const
                      ).map((n, i) => (
                        <td key={i} className={n === 0 ? 'num zero' : 'num'}>
                          {n}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Loaded>
    </>
  );
}

/** "Tue, 9 Dec" for a yyyy-mm-dd India day. */
function dayLabel(day: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}

/** Remote config (FR-ADM-07; admins): each key, edited with a reason. */
export function Settings() {
  const staff = useStaff();
  const { state, reload } = useLoad<z.infer<typeof AdminConfigList>>('/config');
  if (staff.role !== 'admin') return <p className="muted">Admins only.</p>;
  return (
    <>
      <PageHeader
        title="Settings"
        description="Remote settings the apps read within a minute. Every change is recorded with its reason in the audit log."
      />
      <Loaded state={state}>
        {(d) => (
          <ul className="cards">
            {d.data.map((c) => (
              <li key={c.key} className="card">
                <h2>{SETTINGS[c.key]?.name ?? c.key}</h2>
                <p className="muted small">{SETTINGS[c.key]?.help ?? c.description}</p>
                <p>
                  Now: <code data-testid={`value-${c.key}`}>{JSON.stringify(c.value)}</code>
                  {c.updatedAt && (
                    <span className="muted small"> · changed {when(c.updatedAt)}</span>
                  )}
                </p>
                <ConfigEdit k={c.key} value={c.value} done={reload} />
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      <ScenarioQuestions />
      <Products />
      <ReviewAccounts />
    </>
  );
}

/**
 * Play review accounts (T7.1): the accounts Google Play's reviewers sign in with, using the test
 * numbers set in Supabase Auth. Marked here, they count as verified without DigiLocker and are
 * matched with each other; real members never see them, and they never see real members.
 */
function ReviewAccounts() {
  const { state, reload } = useLoad<z.infer<typeof ReviewAccountList>>('/review-accounts');
  const [phone, setPhone] = useState('');
  const [gender, setGender] = useState<'female' | 'male'>('female');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const digits = phone.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');

  const submit = async () => {
    setBusy(true);
    setMessage(null);
    const err = await act('/review-accounts', { phone: `+91${digits}`, gender });
    setBusy(false);
    if (err)
      return setMessage({
        error: true,
        text:
          err === 'Not found'
            ? 'No account with a profile for this number. Sign in with it in the app and finish onboarding first.'
            : err,
      });
    setPhone('');
    setMessage({ error: false, text: 'Marked as a review account.' });
    reload();
  };

  return (
    <section className="card" aria-labelledby="review-title" data-testid="review-accounts">
      <h2 id="review-title">Play review accounts</h2>
      <p className="muted small">
        For Google Play&apos;s reviewers only. Set the test numbers and their code in Supabase Auth
        first, sign in with each in the app and finish onboarding, then mark them here. A review
        account counts as verified without DigiLocker and is matched with the other review accounts;
        real members never see it, and it never sees real members. Never mark a real member&apos;s
        number.
      </p>
      <Loaded state={state}>
        {(d) =>
          d.data.length ? (
            <ul className="stack small">
              {d.data.map((r) => (
                <li key={r.userId}>
                  <Link href={`/users/${r.userId}`}>{r.displayName}</Link>{' '}
                  <span className="muted">
                    · {r.gender ?? 'no gender'} · marked {when(r.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">None yet.</p>
          )
        }
      </Loaded>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label>
          Test number (+91)
          <input
            inputMode="numeric"
            autoComplete="off"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="98765 43210"
            data-testid="review-phone"
          />
        </label>
        <label>
          Gender to record
          <select
            value={gender}
            onChange={(e) => setGender(e.target.value as 'female' | 'male')}
            data-testid="review-gender"
          >
            <option value="female">Female</option>
            <option value="male">Male</option>
          </select>
        </label>
        {message && (
          <p
            role={message.error ? 'alert' : 'status'}
            className={message.error ? 'error' : 'muted'}
          >
            {message.text}
          </p>
        )}
        <button
          type="submit"
          className="primary"
          disabled={busy || !/^[6-9]\d{9}$/.test(digits)}
          data-testid="review-mark"
        >
          Mark as review account
        </button>
      </form>
    </section>
  );
}

function ConfigEdit({ k, value, done }: { k: string; value: unknown; done: () => void }) {
  // On or off, a number or a version: the box takes it as people write it. Anything else is JSON.
  const plain = typeof value !== 'object' || value === null;
  const onOff = typeof value === 'boolean';
  const [text, setText] = useState(
    value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value),
  );
  return (
    <ReasonForm
      label="Save"
      testId={`config-${k}`}
      submit={async (reason) => {
        let parsed: unknown;
        try {
          parsed =
            plain && text.trim() === ''
              ? null
              : typeof value === 'string'
                ? text.trim()
                : JSON.parse(text);
        } catch {
          return plain ? 'Enter a number.' : 'The value is not valid JSON.';
        }
        const err = await act(`/config/${encodeURIComponent(k)}`, { value: parsed, reason }, 'PUT');
        if (!err) done();
        return err;
      }}
    >
      <label>
        {plain ? 'New value' : 'New value (JSON)'}
        {onOff ? (
          <select
            value={text}
            onChange={(e) => setText(e.target.value)}
            data-testid={`config-${k}-value`}
          >
            <option value="true">On</option>
            <option value="false">Off</option>
          </select>
        ) : (
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            data-testid={`config-${k}-value`}
          />
        )}
      </label>
    </ReasonForm>
  );
}

/** Audit actions in plain words; unknown ones show as recorded. */
const AUDIT_ACTIONS: Record<string, string> = {
  'moderation.report.actioned': 'Decided a report',
  'moderation.action.warn': 'Warned a member',
  'moderation.action.suspend': 'Suspended a member',
  'moderation.action.ban': 'Banned a member',
  'moderation.action.pause': 'Paused an account (broker risk)',
  'moderation.action.remove_content': 'Removed content',
  'moderation.action.restore': 'Restored an account',
  'moderation.action.review': 'Reviewed an automatic pause',
  'moderation.listing.approve': 'Approved a listing',
  'moderation.listing.reject': 'Rejected a listing',
  'moderation.appeal.decide': 'Decided an appeal',
  'admin.config.update': 'Changed a setting',
  'admin.staff.grant': 'Gave a staff role',
  'admin.staff.revoke': 'Removed a staff role',
  'admin.pii.phone': 'Revealed a phone number',
  'admin.pii.address': 'Revealed an address',
  'admin.member.lookup': 'Looked up a member by number',
  'admin.phone.change': 'Changed a member’s number',
  'admin.review_account.mark': 'Marked a Play review account',
  'account.deletion_requested': 'Asked to delete their account',
  'pii.share.phone': 'Shared their number in a chat',
  'pii.share.address': "Shared a flat's address",
};

/** A metadata value, short: objects and long text are trimmed. */
function short(v: unknown): string {
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/** The audit log (admins): who did what, newest first. */
export function AuditLog() {
  const staff = useStaff();
  const [cursor, setCursor] = useState<string | null>(null);
  const { state } = useLoad<z.infer<typeof AuditLogPage>>(
    `/audit-log${cursor ? `?cursor=${cursor}` : ''}`,
  );
  if (staff.role !== 'admin') return <p className="muted">Admins only.</p>;
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Everything staff did, and every time personal data was shown or shared, newest first. It cannot be changed or deleted."
      />
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState icon="list" title="Nothing recorded yet" />
          ) : (
            <>
              <div className="table-scroll" tabIndex={0} role="region" aria-label="Table">
                <table className="queue" data-testid="audit">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Who</th>
                      <th>What</th>
                      <th>On</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.data.map((e) => (
                      <tr key={e.id}>
                        <td className="when">{when(e.createdAt)}</td>
                        <td>
                          <span className={`role role-${e.actorRole}`}>{e.actorRole}</span>
                          {e.actorId ? (
                            <span className="muted small mono"> {e.actorId.slice(0, 8)}</span>
                          ) : null}
                        </td>
                        <td>
                          {AUDIT_ACTIONS[e.action] ?? e.action}
                          {AUDIT_ACTIONS[e.action] && (
                            <span className="muted small mono block">{e.action}</span>
                          )}
                        </td>
                        <td>
                          {e.targetType === 'user' && e.targetId ? (
                            <Link href={`/users/${e.targetId}`}>Member</Link>
                          ) : (
                            <span className="muted small">
                              {e.targetType} <span className="mono">{e.targetId?.slice(0, 8)}</span>
                            </span>
                          )}
                        </td>
                        <td>
                          {e.metadata && typeof e.metadata === 'object' ? (
                            <ul className="chips">
                              {Object.entries(e.metadata as Record<string, unknown>).map(
                                ([k, v]) => (
                                  <li key={k}>
                                    <span className="muted">{k}</span> {short(v)}
                                  </li>
                                ),
                              )}
                            </ul>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager
                older={!!d.page.nextCursor}
                atNewest={!cursor}
                onNewest={() => setCursor(null)}
                onOlder={() => setCursor(d.page.nextCursor)}
              />
            </>
          )
        }
      </Loaded>
    </>
  );
}
