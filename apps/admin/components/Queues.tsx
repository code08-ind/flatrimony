'use client';
import type { z } from 'zod';
import type {
  AdminAppealQueue,
  AdminBrokerQueue,
  AdminFailedVerificationQueue,
  AdminListingQueue,
} from '@flatrimony/shared';
import { useState } from 'react';
import { act, EmptyState, Loaded, MemberLink, PageHeader, ReasonForm, useLoad, when } from './ui';

const countOf = <T,>(state: { kind: string; data?: { data: T[] } }) =>
  state.kind === 'ok' && state.data ? { count: state.data.data.length } : {};

/** Listings held for review (FR-ADM-02, FR-LST-08): approve or reject, with a reason. */
export function ListingQueue() {
  const { state, reload } = useLoad<z.infer<typeof AdminListingQueue>>('/listings/review-queue');
  return (
    <>
      <PageHeader
        title="Listings held for review"
        description="Rooms the automatic checks held back (price, photos, wording or the owner's risk). Approve to put one live, or reject it; the owner is told."
        {...countOf(state)}
      />
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState icon="home" title="Nothing waiting for review">
              Listings the checks hold back appear here, highest risk first.
            </EmptyState>
          ) : (
            <ul className="cards" data-testid="listing-queue">
              {d.data.map((l) => (
                <li key={l.id} className="card">
                  <div className="card-head">
                    <h2>{l.title}</h2>
                    {l.riskScore !== null && l.riskScore !== undefined && (
                      <span className={`risk ${l.riskScore >= 60 ? 'risk-high' : ''}`}>
                        Risk {l.riskScore}
                      </span>
                    )}
                  </div>
                  <dl className="meta">
                    <div>
                      <dt>Owner</dt>
                      <dd>
                        <MemberLink member={l.owner} />
                      </dd>
                    </div>
                    <div>
                      <dt>Rent a person</dt>
                      <dd>₹{l.rentPerPersonInr.toLocaleString('en-IN')}</dd>
                    </div>
                    <div>
                      <dt>Updated</dt>
                      <dd>{when(l.updatedAt)}</dd>
                    </div>
                  </dl>
                  {l.reviewNotes && <p className="quote">Checks: {l.reviewNotes}</p>}
                  <div className="row">
                    <ReasonForm
                      label="Approve (goes live)"
                      reasonLabel={`Reason to approve "${l.title}"`}
                      testId={`approve-${l.id}`}
                      submit={async (reason) => {
                        const err = await act(`/listings/${l.id}/approve`, { reason });
                        if (!err) reload();
                        return err;
                      }}
                    />
                    <ReasonForm
                      label="Reject (removed)"
                      reasonLabel={`Reason to reject "${l.title}"`}
                      danger
                      testId={`reject-${l.id}`}
                      submit={async (reason) => {
                        const err = await act(`/listings/${l.id}/reject`, { reason });
                        if (!err) reload();
                        return err;
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </>
  );
}

/** Members by broker risk (PRD §9.3): held accounts first, with the automatic pause to review. */
export function BrokerQueue() {
  const { state, reload } = useLoad<z.infer<typeof AdminBrokerQueue>>('/broker-signals');
  return (
    <>
      <PageHeader
        title="Broker risk"
        description="Members by their broker risk score, from reports, asking for money and copied listings. Accounts paused automatically come first: keep the pause or restore them."
        {...countOf(state)}
      />
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState icon="shield" title="No broker signals">
              Members show up here when reports or their behaviour suggest they are brokers.
            </EmptyState>
          ) : (
            <table className="queue" data-testid="broker-queue">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Score</th>
                  <th>Signals</th>
                  <th>Last signal</th>
                  <th>Automatic pause</th>
                </tr>
              </thead>
              <tbody>
                {d.data.map((b) => (
                  <tr key={b.member.id}>
                    <td>
                      <MemberLink member={b.member} />
                    </td>
                    <td>
                      <span className="score">
                        <span className="score-bar" aria-hidden="true">
                          <span style={{ width: `${Math.min(100, b.score)}%` }} />
                        </span>
                        {b.score}
                      </span>
                    </td>
                    <td>{b.signals}</td>
                    <td className="when">{when(b.lastSignalAt)}</td>
                    <td>
                      {b.pendingActionId ? (
                        <PauseReview actionId={b.pendingActionId} done={reload} />
                      ) : b.onHold ? (
                        <span className="tag danger">On hold</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
      </Loaded>
    </>
  );
}

function PauseReview({ actionId, done }: { actionId: string; done: () => void }) {
  const [outcome, setOutcome] = useState<'uphold' | 'restore'>('uphold');
  return (
    <ReasonForm
      label="Record the review"
      testId={`review-${actionId}`}
      submit={async (reason) => {
        const err = await act(`/actions/${actionId}/review`, { outcome, reason });
        if (!err) done();
        return err;
      }}
    >
      <label>
        Outcome
        <select
          value={outcome}
          onChange={(e) => setOutcome(e.target.value as 'uphold' | 'restore')}
        >
          <option value="uphold">Keep the pause</option>
          <option value="restore">Restore the account</option>
        </select>
      </label>
    </ReasonForm>
  );
}

/** Open appeals (PRD §9.4): decided by someone other than who acted; upholding reverses it. */
export function AppealQueue() {
  const { state, reload } = useLoad<z.infer<typeof AdminAppealQueue>>('/appeals');
  return (
    <>
      <PageHeader
        title="Appeals"
        description="Members asking to reverse an action on their account. Someone other than who acted decides; upholding an appeal reverses the action."
        {...countOf(state)}
      />
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState icon="scale" title="No open appeals">
              When a member appeals a warning, suspension, pause or ban, it waits here.
            </EmptyState>
          ) : (
            <ul className="cards" data-testid="appeal-queue">
              {d.data.map((a) => (
                <li key={a.id} className="card">
                  <h2>
                    <MemberLink member={a.member} /> appeals{' '}
                    {ACTION_NOUNS[a.action.action] ?? `a ${a.action.action}`}
                  </h2>
                  <p className="muted small">
                    Action by {a.action.actorRole} on {when(a.action.createdAt)}: {a.action.reason}
                  </p>
                  <p className="quote">{a.message}</p>
                  <AppealDecision id={a.id} done={reload} />
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </>
  );
}

function AppealDecision({ id, done }: { id: string; done: () => void }) {
  const [outcome, setOutcome] = useState<'dismissed' | 'actioned'>('dismissed');
  return (
    <ReasonForm
      label="Decide the appeal"
      testId={`appeal-${id}`}
      submit={async (note) => {
        const err = await act(`/appeals/${id}/decision`, { outcome, note });
        if (!err) done();
        return err;
      }}
    >
      <label>
        Outcome
        <select
          value={outcome}
          onChange={(e) => setOutcome(e.target.value as 'dismissed' | 'actioned')}
        >
          <option value="dismissed">The action stands</option>
          <option value="actioned">Uphold the appeal (reverse the action)</option>
        </select>
      </label>
    </ReasonForm>
  );
}

/** Failed verifications of the last 30 days (FR-ADM-02). */
export function VerificationQueue() {
  const { state } = useLoad<z.infer<typeof AdminFailedVerificationQueue>>('/verifications/failed');
  return (
    <>
      <PageHeader
        title="Failed verifications"
        description="DigiLocker and work or college email checks that failed in the last 30 days, to spot problems with a provider or repeated attempts."
        {...countOf(state)}
      />
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState icon="idCard" title="No failed verifications">
              Nothing failed in the last 30 days.
            </EmptyState>
          ) : (
            <table className="queue">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Check</th>
                  <th>Why it failed</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {d.data.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <MemberLink member={v.member} />
                    </td>
                    <td>
                      <span className="tag">{VERIFICATION_TYPES[v.type] ?? v.type}</span>
                    </td>
                    <td>{v.failureCode ? (FAILURES[v.failureCode] ?? v.failureCode) : '—'}</td>
                    <td className="when">{when(v.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
      </Loaded>
    </>
  );
}

const VERIFICATION_TYPES: Record<string, string> = {
  digilocker: 'DigiLocker',
  work_email: 'Work email',
  college_email: 'College email',
};

/** Failure codes in plain words (the code itself is kept in the database). */
const FAILURES: Record<string, string> = {
  name_mismatch: 'Name did not match the profile',
  underage: 'Under 18',
  provider_error: 'Provider error',
  user_cancelled: 'Cancelled by the member',
  identity_in_use: 'Identity already used by another account',
  banned: 'Banned identity',
  email_in_use: 'Email already used by another account',
};

/** "appeals a warning", not "appeals a warn". */
const ACTION_NOUNS: Record<string, string> = {
  warn: 'a warning',
  suspend: 'a suspension',
  ban: 'a ban',
  pause: 'a pause',
  remove_content: 'a content removal',
};
