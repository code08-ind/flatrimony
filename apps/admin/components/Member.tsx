'use client';
import { cleanEmail } from '../lib/client/auth';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { z } from 'zod';
import type { AdminMemberView } from '@flatrimony/shared';
import { adminApi, problemTitle } from '../lib/client/api';
import { useStaff } from './context';
import {
  CATEGORIES,
  GENDERS,
  INTENTS,
  LISTING_STATUS,
  REPORT_STATUS,
  VERIFICATION_STATUS,
  VERIFICATION_TYPES,
} from './labels';
import { MemberPurchases } from './Payments';
import { ActionList, REASONS } from './Reports';
import { act, day, Loaded, MemberLink, PageHeader, ReasonForm, useLoad, when } from './ui';

type View = z.infer<typeof AdminMemberView>;

/** One member as staff see them: state and history, contact details masked (FR-ADM-04). */
export function MemberView({ id }: { id: string }) {
  const { state, reload } = useLoad<View>(`/users/${id}`);
  const staff = useStaff();
  // Kept here: the reload after a change remounts the cards below.
  const [emailChanged, setEmailChanged] = useState<string | null>(null);
  return (
    <Loaded state={state}>
      {(v) => (
        <>
          <h1>
            {v.member.displayName}
            {v.member.deleted && <span className="tag">deleted</span>}
            {v.member.banned && <span className="tag danger">banned</span>}
          </h1>
          <dl className="facts" data-testid="member-facts">
            <dt>Email</dt>
            <dd data-testid="email-masked">{v.emailMasked ?? '—'}</dd>
            <dt>Looking for</dt>
            <dd>
              {INTENTS[v.member.intent] ?? v.member.intent}
              {v.member.category ? ` · ${CATEGORIES[v.member.category] ?? v.member.category}` : ''}
            </dd>
            <dt>DigiLocker</dt>
            <dd>
              {v.member.identityVerified
                ? `verified${v.member.verifiedGender ? ` (${GENDERS[v.member.verifiedGender] ?? v.member.verifiedGender})` : ''}`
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
                    · {REPORT_STATUS[r.status] ?? r.status} · {when(r.createdAt)}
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
                    {l.title}{' '}
                    <span className="muted">({LISTING_STATUS[l.status] ?? l.status})</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {v.stay && (
            <section className="card" data-testid="member-stay">
              <h2>Home</h2>
              <p>
                {v.stay.status === 'active' ? 'Lives' : 'Waiting to confirm a stay'} with{' '}
                {v.stay.others.map((o, i) => (
                  <span key={o.id}>
                    {i > 0 && ', '}
                    <MemberLink member={o} />
                  </span>
                ))}{' '}
                <span className="muted">
                  since {day(v.stay.joinedOn)}
                  {v.stay.leavingOn ? `, moving out on ${day(v.stay.leavingOn)}` : ''}
                </span>
              </p>
              {staff.role === 'admin' && (
                <>
                  <p className="muted small">
                    Removing them closes the home, its chat and its bills for them at once, and
                    tells everyone there. With fewer than two people left, the stay ends. A ban does
                    not do this by itself.
                  </p>
                  <ReasonForm
                    label="Remove from this home"
                    danger
                    testId="remove-from-stay"
                    submit={async (reason) => {
                      const err = await act(`/users/${id}/remove-from-stay`, { reason });
                      if (!err) reload();
                      return err;
                    }}
                  />
                </>
              )}
            </section>
          )}
          <section className="card">
            <h2>Verifications</h2>
            {v.verifications.length === 0 ? (
              <p className="muted">None.</p>
            ) : (
              <ul className="plain">
                {v.verifications.map((x, i) => (
                  <li key={i}>
                    {VERIFICATION_TYPES[x.type] ?? x.type}:{' '}
                    {VERIFICATION_STATUS[x.status] ?? x.status}{' '}
                    {x.completedAt ? `· ${when(x.completedAt)}` : ''}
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
              <MemberPurchases userId={id} />
              {!v.member.deleted && (
                <ChangeEmail
                  userId={id}
                  done={emailChanged}
                  onDone={(message) => {
                    setEmailChanged(message);
                    reload();
                  }}
                />
              )}
              {!v.member.banned && staff.userId !== id && (
                <section className="card">
                  <h2>Ban</h2>
                  <p className="muted small">
                    By email, every device and the DigiLocker identity; the account is suspended for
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

/** Admin only: the page of a member who wrote to support, by their exact email (audited). */
export function FindMember() {
  const staff = useStaff();
  const router = useRouter();
  const [email, setEmail] = useState('');
  if (staff.role !== 'admin') return <p className="muted">Admins only.</p>;
  return (
    <>
      <PageHeader
        title="Find a member"
        description="By the exact email they signed up with, for example when they write to support. Your reason is recorded in the audit log; the address is not."
      />
      <section className="card">
        <ReasonForm
          label="Find"
          testId="lookup"
          submit={async (reason) => {
            const address = cleanEmail(email);
            if (!address) return 'Enter a valid email address.';
            try {
              const r = await adminApi<{ userId: string }>('/users/lookup', {
                method: 'POST',
                body: { email: address, reason },
              });
              if (r.status === 404) return 'Nobody signed up with this email.';
              if (r.status !== 200) return problemTitle(r.body);
              router.push(`/users/${r.body.userId}`);
              return null;
            } catch {
              return 'No connection. Try again.';
            }
          }}
        >
          <label>
            Email address
            <input
              type="email"
              autoComplete="off"
              value={email}
              maxLength={254}
              onChange={(e) => setEmail(e.target.value)}
              data-testid="lookup-email"
            />
          </label>
        </ReasonForm>
      </section>
    </>
  );
}

/** Admin only: show an email or a flat's address, with the reason audited first. */
function Reveal({ userId, listings }: { userId: string; listings: View['listings'] }) {
  const [field, setField] = useState<'email' | 'address'>('email');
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
          <select value={field} onChange={(e) => setField(e.target.value as 'email' | 'address')}>
            <option value="email">Email address</option>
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

/**
 * Admin only (FR-AUTH-03): a member who lost their old mailbox gets a new address, once support has
 * checked it is them. Every session ends and the old phones stop getting pushes; the reason is
 * audited, never the address.
 */
function ChangeEmail({
  userId,
  done,
  onDone,
}: {
  userId: string;
  done: string | null;
  onDone: (message: string) => void;
}) {
  const [email, setEmail] = useState('');
  return (
    <section className="card">
      <h2>Change email address</h2>
      <p className="muted small">
        Only when the member has lost their old mailbox and you have checked it is them. They are
        signed out everywhere and sign in with the new email.
      </p>
      <ReasonForm
        label="Change email"
        testId="email-change"
        submit={async (reason) => {
          const address = cleanEmail(email);
          if (!address) return 'Enter a valid email address.';
          try {
            const r = await adminApi<{ sessionsEnded: number }>(`/users/${userId}/email`, {
              method: 'POST',
              body: { newEmail: address, reason },
            });
            if (r.status !== 200) return problemTitle(r.body, 'The email was not changed.');
            setEmail('');
            onDone(
              `Changed. ${r.body.sessionsEnded} session${r.body.sessionsEnded === 1 ? '' : 's'} ended.`,
            );
            return null;
          } catch {
            return 'No connection. Try again.';
          }
        }}
      >
        <label>
          New email address
          <input
            type="email"
            autoComplete="off"
            value={email}
            maxLength={254}
            onChange={(e) => setEmail(e.target.value)}
            data-testid="email-change-address"
          />
        </label>
      </ReasonForm>
      {done && (
        <p className="muted" role="status" data-testid="email-change-done">
          {done}
        </p>
      )}
    </section>
  );
}
