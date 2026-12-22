'use client';
import type { z } from 'zod';
import type {
  AdminAppealQueue,
  AdminBrokerQueue,
  AdminFailedVerificationQueue,
  AdminListingQueue,
  AdminPhotoQueue,
} from '@flatrimony/shared';
import { useState } from 'react';
import { ROOM_TYPES, VERIFICATION_TYPES } from './labels';
import {
  act,
  day,
  EmptyState,
  Loaded,
  MemberLink,
  PageHeader,
  ReasonForm,
  useLoad,
  when,
} from './ui';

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
                      <dt>Other costs a person</dt>
                      <dd>₹{l.monthlyCostsInr.toLocaleString('en-IN')} a month</dd>
                    </div>
                    <div>
                      <dt>Deposit a person</dt>
                      <dd>₹{l.depositPerPersonInr.toLocaleString('en-IN')}</dd>
                    </div>
                    <div>
                      <dt>Room</dt>
                      <dd>
                        {l.bhk} BHK, {ROOM_TYPES[l.roomType] ?? l.roomType}, {l.area}
                      </dd>
                    </div>
                    <div>
                      <dt>Available from</dt>
                      <dd>{day(l.availableFrom)}</dd>
                    </div>
                    <div>
                      <dt>Updated</dt>
                      <dd>{when(l.updatedAt)}</dd>
                    </div>
                  </dl>
                  {l.reviewNotes && <p className="quote">Checks: {l.reviewNotes}</p>}
                  <p className={l.description ? 'listing-text' : 'muted'}>
                    {l.description ?? 'No description.'}
                  </p>
                  {l.photos.length === 0 ? (
                    <p className="muted small">No photos.</p>
                  ) : (
                    <ul className="review-photos">
                      {l.photos.map((p, i) => (
                        <li key={p.id}>
                          {p.url ? (
                            <a href={p.url} target="_blank" rel="noreferrer">
                              <img src={p.url} alt={`Photo ${i + 1} of "${l.title}"`} />
                            </a>
                          ) : (
                            <span className="muted small">Photo {i + 1} did not load</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {l.videoUrl && (
                    <a href={l.videoUrl} target="_blank" rel="noreferrer">
                      Watch the walkthrough video
                    </a>
                  )}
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

type Photo = z.infer<typeof AdminPhotoQueue>['data'][number];

/**
 * Profile photos waiting for a moderator (FR-PROF-03): members see only approved ones, so this queue
 * decides who can be recognised. Approving takes one click; rejecting needs a reason, and the
 * member is told and can appeal.
 */
export function PhotoQueue() {
  const { state, reload } = useLoad<z.infer<typeof AdminPhotoQueue>>('/photos/review-queue');
  return (
    <>
      <PageHeader
        title="Photos to check"
        description="New profile photos, oldest first. Nobody else sees a photo until it is approved. Approve a clear photo of the member; reject anything that shows contact details, nudity, someone else or no person at all."
        {...(state.kind === 'ok' ? { count: state.data.total } : {})}
      />
      <Loaded state={state}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState icon="idCard" title="No photos to check">
              New profile photos wait here until someone approves them.
            </EmptyState>
          ) : (
            <PhotoCards photos={d.data} total={d.total} reload={reload} />
          )
        }
      </Loaded>
    </>
  );
}

/** Decided photos leave the page at once; the next ones load when this page is done. */
function PhotoCards({
  photos,
  total,
  reload,
}: {
  photos: Photo[];
  total: number;
  reload: () => void;
}) {
  const [decided, setDecided] = useState<string[]>([]);
  const left = photos.filter((p) => !decided.includes(p.id));
  const done = (id: string) => {
    if (left.length === 1) reload();
    else setDecided((now) => [...now, id]);
  };
  return (
    <>
      <ul className="photo-review" data-testid="photo-queue">
        {left.map((p) => (
          <PhotoCard key={p.id} photo={p} done={() => done(p.id)} />
        ))}
      </ul>
      {total > photos.length && (
        <p className="muted small">{total - photos.length} more load when these are decided.</p>
      )}
    </>
  );
}

function PhotoCard({ photo, done }: { photo: Photo; done: () => void }) {
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = photo.owner.displayName;
  const decide = async (path: 'approve' | 'reject', body: object) => {
    setBusy(true);
    setError(null);
    const err = await act(`/photos/${photo.id}/${path}`, body);
    setBusy(false);
    if (!err) done();
    return err;
  };
  return (
    <li className="card" data-testid={`photo-${photo.id}`}>
      {photo.url ? (
        <a href={photo.url} target="_blank" rel="noreferrer">
          <img src={photo.url} alt={`Photo ${name} added`} />
        </a>
      ) : (
        <p className="photo-missing muted small">The photo did not load. Reload the page.</p>
      )}
      <p>
        <MemberLink member={photo.owner} />
        <span className="muted small">
          {photo.isMain ? 'Main photo · ' : ''}
          {when(photo.createdAt)}
        </span>
      </p>
      {photo.hasFace === false && <p className="tag danger">No face found</p>}
      {rejecting ? (
        <div className="stack">
          <ReasonForm
            label="Reject the photo"
            reasonLabel={`Why ${name}'s photo is rejected`}
            danger
            testId={`reject-photo-${photo.id}`}
            submit={(reason) => decide('reject', { reason })}
          />
          <button type="button" className="secondary" onClick={() => setRejecting(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="row">
          <button
            type="button"
            className="primary"
            disabled={busy || !photo.url}
            aria-label={`Approve ${name}'s photo`}
            onClick={() => void decide('approve', {}).then(setError)}
          >
            Approve
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            aria-label={`Reject ${name}'s photo`}
            onClick={() => setRejecting(true)}
          >
            Reject
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </li>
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
            <div className="table-scroll" tabIndex={0} role="region" aria-label="Table">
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
            </div>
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
            <div className="table-scroll" tabIndex={0} role="region" aria-label="Table">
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
            </div>
          )
        }
      </Loaded>
    </>
  );
}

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
