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
import { act, Loaded, ReasonForm, useLoad, when } from './ui';

/** The dashboard (FR-ADM-06): what needs attention now, and the last 14 days. */
export function Dashboard() {
  const { state } = useLoad<z.infer<typeof AdminMetrics>>('/metrics/daily?days=14');
  return (
    <>
      <h1>Dashboard</h1>
      <Loaded state={state}>
        {(m) => (
          <>
            <ul className="tiles" data-testid="now">
              <li className="card">
                <Link href="/reports">Open reports</Link>
                <strong>{m.now.openReports}</strong>
                {m.now.overdueReports > 0 && (
                  <span className="tag danger">{m.now.overdueReports} overdue</span>
                )}
              </li>
              <li className="card">
                <Link href="/brokers">Accounts on hold</Link>
                <strong>{m.now.accountsOnHold}</strong>
              </li>
              <li className="card">
                <Link href="/appeals">Open appeals</Link>
                <strong>{m.now.openAppeals}</strong>
              </li>
              <li className="card">
                <span>Active listings</span>
                <strong>{m.now.activeListings}</strong>
              </li>
            </ul>
            <h2>By day (India time)</h2>
            <table className="queue">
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
                    <td>{d.day}</td>
                    <td>{d.signups}</td>
                    <td>{d.verifications}</td>
                    <td>{d.matches}</td>
                    <td>{d.reports}</td>
                    <td>{d.listingsPublished}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Loaded>
    </>
  );
}

/** Remote config (FR-ADM-07; admins): each key, edited with a reason. */
export function Settings() {
  const staff = useStaff();
  const { state, reload } = useLoad<z.infer<typeof AdminConfigList>>('/config');
  if (staff.role !== 'admin') return <p className="muted">Admins only.</p>;
  return (
    <>
      <h1>Settings</h1>
      <p className="muted">
        Apps read these within a minute. Every change is recorded with its reason.
      </p>
      <Loaded state={state}>
        {(d) => (
          <ul className="cards">
            {d.data.map((c) => (
              <li key={c.key} className="card">
                <h2>
                  <code>{c.key}</code> {c.isPublic && <span className="tag">public</span>}
                </h2>
                {c.description && <p className="muted small">{c.description}</p>}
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
  const [text, setText] = useState(JSON.stringify(value));
  return (
    <ReasonForm
      label="Save"
      testId={`config-${k}`}
      submit={async (reason) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return 'Write the value as JSON: a number, true/false, "text" in quotes, or null.';
        }
        const err = await act(`/config/${encodeURIComponent(k)}`, { value: parsed, reason }, 'PUT');
        if (!err) done();
        return err;
      }}
    >
      <label>
        New value (JSON)
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          data-testid={`config-${k}-value`}
        />
      </label>
    </ReasonForm>
  );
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
      <h1>Audit log</h1>
      <Loaded state={state}>
        {(d) => (
          <>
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
                      {e.actorRole}
                      {e.actorId ? (
                        <span className="muted small"> {e.actorId.slice(0, 8)}</span>
                      ) : null}
                    </td>
                    <td>{e.action}</td>
                    <td>
                      {e.targetType === 'user' && e.targetId ? (
                        <Link href={`/users/${e.targetId}`}>member</Link>
                      ) : (
                        <span className="muted small">
                          {e.targetType} {e.targetId?.slice(0, 8)}
                        </span>
                      )}
                    </td>
                    <td className="small">{e.metadata ? JSON.stringify(e.metadata) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.page.nextCursor && (
              <button
                type="button"
                className="secondary"
                onClick={() => setCursor(d.page.nextCursor)}
              >
                Older
              </button>
            )}
          </>
        )}
      </Loaded>
    </>
  );
}
