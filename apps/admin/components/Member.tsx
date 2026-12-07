'use client';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import type { AdminMemberView } from '@flatrimony/shared';
import { adminApi, problemTitle } from '../lib/client/api';
import { useStaff } from './context';
import { ActionList, REASONS } from './Reports';
import { act, Loaded, ReasonForm, useLoad, when } from './ui';

type View = z.infer<typeof AdminMemberView>;

/** One member as staff see them: state and history, contact details masked (FR-ADM-04). */
export function MemberView({ id }: { id: string }) {
  const { state, reload } = useLoad<View>(`/users/${id}`);
  const staff = useStaff();
  return (
    <Loaded state={state}>
      {(v) => (
        <>
          <h1>
            {v.member.displayName}
            {v.member.deleted && <span className="tag"> deleted</span>}
            {v.member.banned && <span className="tag danger"> banned</span>}
          </h1>
          <dl className="facts" data-testid="member-facts">
            <dt>Phone</dt>
            <dd data-testid="phone-masked">{v.phoneMasked ?? '—'}</dd>
            <dt>Looking for</dt>
            <dd>
              {v.member.intent}
              {v.member.category ? ` · ${v.member.category}` : ''}
            </dd>
            <dt>DigiLocker</dt>
            <dd>
              {v.member.identityVerified
                ? `verified (${v.member.verifiedGender ?? '—'})`
                : 'not verified'}
            </dd>
            <dt>State</dt>
            <dd>
              {v.member.onHold
                ? 'on hold for review'
                : v.member.isPaused
                  ? 'paused'
                  : v.member.suspendedUntil
                    ? `suspended until ${when(v.member.suspendedUntil)}`
                    : v.member.banned
                      ? 'banned'
                      : 'active'}
            </dd>
            <dt>Joined</dt>
            <dd>{when(v.member.createdAt)}</dd>
            <dt>Last active</dt>
            <dd>{when(v.member.lastActiveAt)}</dd>
            <dt>Broker risk</dt>
            <dd>{v.broker ? `${v.broker.score} (${v.broker.signals} signals)` : '—'}</dd>
            <dt>Reports made</dt>
            <dd>{v.reportsMade}</dd>
          </dl>
          <section className="card">
            <h2>Reports about them</h2>
            {v.reportsAbout.length === 0 ? (
              <p className="muted">None.</p>
            ) : (
              <ul className="plain">
                {v.reportsAbout.map((r) => (
                  <li key={r.id}>
                    <Link href={`/reports/${r.id}`}>
                      {REASONS[r.reason] ?? r.reason} · P{r.priority}
                    </Link>{' '}
                    · {r.status} · {when(r.createdAt)}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card">
            <h2>Listings</h2>
            {v.listings.length === 0 ? (
              <p className="muted">None.</p>
            ) : (
              <ul className="plain">
                {v.listings.map((l) => (
                  <li key={l.id}>
                    {l.title} <span className="muted">({l.status})</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card">
            <h2>Verifications</h2>
            {v.verifications.length === 0 ? (
              <p className="muted">None.</p>
            ) : (
              <ul className="plain">
                {v.verifications.map((x, i) => (
                  <li key={i}>
                    {x.type}: {x.status} {x.completedAt ? `· ${when(x.completedAt)}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card">
            <h2>Actions</h2>
            <ActionList actions={v.actions} />
          </section>
          {staff.role === 'admin' && (
            <>
              <Reveal userId={id} listings={v.listings} />
              {!v.member.banned && staff.userId !== id && (
                <section className="card">
                  <h2>Ban</h2>
                  <p className="muted small">
                    By phone, every device and the DigiLocker identity; the account is suspended for
                    good and signed out everywhere.
                  </p>
                  <ReasonForm
                    label="Ban this member"
                    danger
                    testId="ban"
                    submit={async (reason) => {
                      const err = await act(`/users/${id}/ban`, { reason });
                      if (!err) reload();
                      return err;
                    }}
                  />
                </section>
              )}
            </>
          )}
        </>
      )}
    </Loaded>
  );
}

/** Admin only: show a phone number or a flat's address, with the reason audited first. */
function Reveal({ userId, listings }: { userId: string; listings: View['listings'] }) {
  const [field, setField] = useState<'phone' | 'address'>('phone');
  const [listingId, setListingId] = useState(listings[0]?.id ?? '');
  const [value, setValue] = useState<string | null>(null);
  return (
    <section className="card">
      <h2>Reveal contact details</h2>
      <p className="muted small">
        Only when a safety report needs it. Your reason is recorded in the audit log.
      </p>
      <ReasonForm
        label="Reveal"
        testId="reveal"
        submit={async (reason) => {
          setValue(null);
          try {
            const r = await adminApi<{ value: string }>(`/users/${userId}/pii-access`, {
              method: 'POST',
              body: { field, reason, ...(field === 'address' ? { listingId } : {}) },
            });
            if (r.status !== 200) return problemTitle(r.body, 'Nothing to reveal.');
            setValue(r.body.value);
            return null;
          } catch {
            return 'No connection. Try again.';
          }
        }}
      >
        <label>
          What
          <select value={field} onChange={(e) => setField(e.target.value as 'phone' | 'address')}>
            <option value="phone">Phone number</option>
            {listings.length > 0 && <option value="address">A listing&apos;s address</option>}
          </select>
        </label>
        {field === 'address' && (
          <label>
            Listing
            <select value={listingId} onChange={(e) => setListingId(e.target.value)}>
              {listings.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.title}
                </option>
              ))}
            </select>
          </label>
        )}
      </ReasonForm>
      {value && (
        <p className="revealed" data-testid="revealed">
          {value}
        </p>
      )}
    </section>
  );
}
