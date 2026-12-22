'use client';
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
  const [phoneChanged, setPhoneChanged] = useState<string | null>(null);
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
            <dt>Phone</dt>
            <dd data-testid="phone-masked">{v.phoneMasked ?? '—'}</dd>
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
                <ChangePhone
                  userId={id}
                  done={phoneChanged}
                  onDone={(message) => {
                    setPhoneChanged(message);
                    reload();
                  }}
                />
              )}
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

/** Admin only: the page of a member who wrote to support, by their exact number (audited). */
export function FindMember() {
  const staff = useStaff();
  const router = useRouter();
  const [digits, setDigits] = useState('');
  if (staff.role !== 'admin') return <p className="muted">Admins only.</p>;
  return (
    <>
      <PageHeader
        title="Find a member"
        description="By the exact number they signed up with, for example when they write to support. Your reason is recorded in the audit log; the number is not."
      />
      <section className="card">
        <ReasonForm
          label="Find"
          testId="lookup"
          submit={async (reason) => {
            if (!/^[6-9]\d{9}$/.test(digits)) return 'Enter a 10-digit Indian mobile number.';
            try {
              const r = await adminApi<{ userId: string }>('/users/lookup', {
                method: 'POST',
                body: { phone: `+91${digits}`, reason },
              });
              if (r.status === 404) return 'Nobody signed up with this number.';
              if (r.status !== 200) return problemTitle(r.body);
              router.push(`/users/${r.body.userId}`);
              return null;
            } catch {
              return 'No connection. Try again.';
            }
          }}
        >
          <label>
            Mobile number (10 digits, without +91)
            <input
              inputMode="numeric"
              autoComplete="off"
              value={digits}
              maxLength={10}
              onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 10))}
              data-testid="lookup-number"
            />
          </label>
        </ReasonForm>
      </section>
    </>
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

/**
 * Admin only (FR-AUTH-03): a member who lost their old number gets a new one, once support has
 * checked it is them. Every session ends and the old phones stop getting pushes; the reason is
 * audited, never the number.
 */
function ChangePhone({
  userId,
  done,
  onDone,
}: {
  userId: string;
  done: string | null;
  onDone: (message: string) => void;
}) {
  const [digits, setDigits] = useState('');
  return (
    <section className="card">
      <h2>Change phone number</h2>
      <p className="muted small">
        Only when the member has lost their old number and you have checked it is them. They are
        signed out everywhere and sign in with the new number.
      </p>
      <ReasonForm
        label="Change number"
        testId="phone-change"
        submit={async (reason) => {
          if (!/^[6-9]\d{9}$/.test(digits)) return 'Enter a 10-digit Indian mobile number.';
          try {
            const r = await adminApi<{ sessionsEnded: number }>(`/users/${userId}/phone`, {
              method: 'POST',
              body: { newPhone: `+91${digits}`, reason },
            });
            if (r.status !== 200) return problemTitle(r.body, 'The number was not changed.');
            setDigits('');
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
          New mobile number (10 digits, without +91)
          <input
            inputMode="numeric"
            autoComplete="off"
            value={digits}
            maxLength={10}
            onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 10))}
            data-testid="phone-change-number"
          />
        </label>
      </ReasonForm>
      {done && (
        <p className="muted" role="status" data-testid="phone-change-done">
          {done}
        </p>
      )}
    </section>
  );
}
