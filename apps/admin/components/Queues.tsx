'use client';
import type { z } from 'zod';
import type {
  AdminAppealQueue,
  AdminBrokerQueue,
  AdminFailedVerificationQueue,
  AdminListingQueue,
} from '@flatrimony/shared';
import { useState } from 'react';
import { act, Loaded, MemberLink, ReasonForm, useLoad, when } from './ui';

/** Listings held for review (FR-ADM-02, FR-LST-08): approve or reject, with a reason. */
export function ListingQueue() {
  const { state, reload } = useLoad<z.infer<typeof AdminListingQueue>>('/listings/review-queue');
  return (
    <>
      <h1>Listings held for review</h1>
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <p className="muted">Nothing is waiting for review.</p>
          ) : (
            <ul className="cards" data-testid="listing-queue">
              {d.data.map((l) => (
                <li key={l.id} className="card">
                  <h2>{l.title}</h2>
                  <p className="muted small">
                    Owner <MemberLink member={l.owner} /> · ₹
                    {l.rentPerPersonInr.toLocaleString('en-IN')} a person · risk{' '}
                    {l.riskScore ?? '—'} · updated {when(l.updatedAt)}
                  </p>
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
      <h1>Broker risk</h1>
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <p className="muted">No broker signals.</p>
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
                    <td>{b.score}</td>
                    <td>{b.signals}</td>
                    <td className="when">{when(b.lastSignalAt)}</td>
                    <td>
                      {b.pendingActionId ? (
                        <PauseReview actionId={b.pendingActionId} done={reload} />
                      ) : b.onHold ? (
                        'On hold'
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
      <h1>Appeals</h1>
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <p className="muted">No open appeals.</p>
          ) : (
            <ul className="cards" data-testid="appeal-queue">
              {d.data.map((a) => (
                <li key={a.id} className="card">
                  <h2>
                    <MemberLink member={a.member} /> appeals a {a.action.action}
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
      <h1>Failed verifications</h1>
      <p className="muted">The last 30 days.</p>
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <p className="muted">No failed verifications.</p>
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
                    <td>{v.type}</td>
                    <td>{v.failureCode ?? '—'}</td>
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
