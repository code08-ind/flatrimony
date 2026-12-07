'use client';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import type { AdminConfigList, AdminMetrics, AuditLogPage } from '@flatrimony/shared';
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
    </>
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
