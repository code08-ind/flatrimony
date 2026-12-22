/**
 * Stays (v1.1; FR-PASS-02; docs/05 §8.16). Each call answers the stay, or an error code to show.
 */
import {
  type AddMoveInItemInput,
  type AgreementTermsInput,
  Bill,
  Bills,
  type CreateBillInput,
  Nudges,
  type NudgeTemplate,
  PaymentHandle,
  UpiLink,
  Chore,
  Chores,
  type CreateChoreInput,
  type UpdateChoreInput,
  HouseAgreement,
  HouseAgreements,
  CurrentMoveInLog,
  CurrentReplacement,
  CurrentReviewRound,
  CurrentStay,
  DepositShares,
  MoveInLog,
  MyPassport,
  PhotoUploadUrlResponse,
  QueuedPhotoStatus,
  type PutDepositSharesInput,
  ReplacementOffers,
  ReplacementRequest,
  Stay,
  HomeChatPage,
  HomeMessage,
} from '@flatrimony/shared';
import { pollUpload } from '@flatrimony/client';
import { api, NetworkError } from '../api';

export type StayResult<T> = { ok: true; data: T } | { ok: false; code: string };

async function call<T>(
  path: string,
  init: Parameters<typeof api>[1],
  parse: (body: unknown) => T | undefined,
): Promise<StayResult<T>> {
  try {
    const res = await api(path, init);
    if (res.status >= 200 && res.status < 300) {
      const data = parse(res.body);
      if (data !== undefined) return { ok: true, data };
    }
    const code = (res.body as { code?: unknown } | null)?.code;
    return { ok: false, code: typeof code === 'string' ? code : 'unknown' };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, code: 'network' };
    throw err;
  }
}

const stay = (b: unknown) => {
  const p = Stay.safeParse(b);
  return p.success ? p.data : undefined;
};
const current = (b: unknown) => {
  const p = CurrentStay.safeParse(b);
  return p.success ? p.data.data : undefined;
};

export const fetchCurrentStay = () => call('/stays/current', {}, current);
export const startStay = (matchId: string, startedOn: string) =>
  call('/stays', { method: 'POST', body: { matchId, startedOn } }, stay);
export const confirmStay = (stayId: string) =>
  call(`/stays/${stayId}/confirm`, { method: 'POST' }, stay);
const done = () => true as const;

export const leaveStay = (stayId: string, leftOn: string) =>
  call(`/stays/${stayId}/members/me/leave`, { method: 'POST', body: { leftOn } }, current);

/** Takes a planned move-out back (docs/05 §8.16). */
export const stayOn = (stayId: string) =>
  call(`/stays/${stayId}/members/me/leave`, { method: 'DELETE' }, stay);
/** Agrees that a housemate is removed, or takes that back. */
export const voteRemoval = (stayId: string, userId: string, agree: boolean) =>
  call(
    `/stays/${stayId}/members/${userId}/removal-vote`,
    { method: agree ? 'PUT' : 'DELETE' },
    stay,
  );

/** Homes that chose the caller as a replacement and wait for their answer (FR-REPL-03). */
export const fetchReplacementOffers = () =>
  call('/me/replacement-offers', {}, (b) => {
    const p = ReplacementOffers.safeParse(b);
    return p.success ? p.data.data : undefined;
  });
export const answerReplacementOffer = (requestId: string, accept: boolean) =>
  call(`/replacements/${requestId}/answer`, { method: 'POST', body: { accept } }, done);

const round = (b: unknown) => {
  const p = CurrentReviewRound.safeParse(b);
  return p.success ? p.data.data : undefined;
};
export const fetchReviewRound = (locale: 'en' | 'hi') =>
  call('/review-rounds/current', { locale }, round);
export const submitConfirmations = (
  roundId: string,
  confirmations: { toUserId: string; tagId: string; verdict: 'confirmed' | 'disputed' }[],
) =>
  call(
    `/review-rounds/${roundId}/habit-confirmations`,
    { method: 'POST', body: { confirmations } },
    done,
  );
export const writeReference = (roundId: string, toUserId: string, body: string) =>
  call(`/review-rounds/${roundId}/references`, { method: 'POST', body: { toUserId, body } }, done);

const passport = (b: unknown) => {
  const p = MyPassport.safeParse(b);
  return p.success ? p.data.items : undefined;
};

/** Everything about the member that shows on their Passport (FR-PASS-06). */
export const fetchMyPassport = (locale: 'en' | 'hi') => call('/me/passport', { locale }, passport);
/** Flag an item about the member as unfair or abusive: a report for moderators. */
export const flagPassportItem = (
  itemId: string,
  reason: 'unfair' | 'abusive',
  details: string | undefined,
) =>
  call(
    `/passport/items/${itemId}/flag`,
    { method: 'POST', body: { reason, ...(details ? { details } : {}) } },
    done,
  );

const moveIn = (b: unknown) => {
  const p = MoveInLog.safeParse(b);
  return p.success ? p.data : undefined;
};
const currentMoveIn = (b: unknown) => {
  const p = CurrentMoveInLog.safeParse(b);
  return p.success ? p.data.data : undefined;
};

/** The stay's move-in log, or null (FR-MOVE-01). */
export const fetchMoveInLog = (stayId: string) =>
  call(`/stays/${stayId}/move-in-log`, {}, currentMoveIn);
export const startMoveInLog = (stayId: string) =>
  call(`/stays/${stayId}/move-in-log`, { method: 'POST' }, moveIn);
export const removeMoveInItem = (logId: string, itemId: string) =>
  call(`/move-in-logs/${logId}/items/${itemId}`, { method: 'DELETE' }, moveIn);
export const signMoveInLog = (logId: string) =>
  call(`/move-in-logs/${logId}/sign`, { method: 'POST' }, moveIn);
/** Asks the API for a signed upload URL for one photo. */
export const moveInUploadUrl = (logId: string, sizeBytes: number) =>
  call(
    `/move-in-logs/${logId}/items/upload-url`,
    { method: 'POST', body: { contentType: 'image/jpeg', sizeBytes } },
    (b: unknown) => {
      const p = PhotoUploadUrlResponse.safeParse(b);
      return p.success ? p.data : undefined;
    },
  );
/**
 * Adds the photo to the log. It is processed in the background (`Prefer: respond-async`, 202):
 * this waits for it, then reads the stay's log again.
 */
export async function addMoveInItem(
  stayId: string,
  logId: string,
  item: AddMoveInItemInput,
): Promise<StayResult<MoveInLog>> {
  let res;
  try {
    res = await api(`/move-in-logs/${logId}/items`, {
      method: 'POST',
      body: item,
      prefer: 'respond-async',
    });
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, code: 'network' };
    throw err;
  }
  if (res.status === 201) {
    const log = moveIn(res.body);
    return log ? { ok: true, data: log } : { ok: false, code: 'unknown' };
  }
  if (res.status !== 202) {
    const code = (res.body as { code?: unknown } | null)?.code;
    return { ok: false, code: typeof code === 'string' ? code : 'unknown' };
  }
  const queued = QueuedPhotoStatus.safeParse(res.body);
  if (!queued.success) return { ok: false, code: 'unknown' };
  const done = await pollUpload(async () => {
    const r = await api(`/move-in-logs/${logId}/photo-uploads/${queued.data.id}`);
    const p = QueuedPhotoStatus.safeParse(r.body);
    return r.status === 200 && p.success ? p.data : null;
  });
  if (done === 'timeout') return { ok: false, code: 'upload' };
  if (done.status === 'failed') return { ok: false, code: `photo.${done.error ?? 'failed'}` };
  const log = await fetchMoveInLog(stayId);
  return log.ok && log.data ? { ok: true, data: log.data } : { ok: false, code: 'upload' };
}

const deposits = (b: unknown) => {
  const p = DepositShares.safeParse(b);
  return p.success ? p.data : undefined;
};
/** Deposit shares of a stay (FR-MOVE-03). */
export const fetchDeposits = (stayId: string) =>
  call(`/stays/${stayId}/deposit-shares`, {}, deposits);
export const putDeposits = (stayId: string, shares: PutDepositSharesInput['shares']) =>
  call(`/stays/${stayId}/deposit-shares`, { method: 'PUT', body: { shares } }, deposits);
export const acknowledgeDeposit = (stayId: string) =>
  call(`/stays/${stayId}/deposit-shares/acknowledge`, { method: 'POST' }, deposits);

/** The house agreement of a stay (FR-HOME-04): every version, newest first. */
export const fetchAgreements = (stayId: string) =>
  call(`/stays/${stayId}/agreements`, {}, (b) => {
    const p = HouseAgreements.safeParse(b);
    return p.success ? p.data : undefined;
  });
const agreement = (b: unknown) => {
  const p = HouseAgreement.safeParse(b);
  return p.success ? p.data : undefined;
};
export const writeAgreement = (stayId: string, terms: AgreementTermsInput) =>
  call(`/stays/${stayId}/agreements`, { method: 'POST', body: { terms } }, agreement);
export const signAgreement = (agreementId: string) =>
  call(`/agreements/${agreementId}/sign`, { method: 'POST' }, agreement);

/** The chore rota of a stay (FR-HOME-01). */
export const fetchChores = (stayId: string) =>
  call(`/stays/${stayId}/chores`, {}, (b) => {
    const p = Chores.safeParse(b);
    return p.success ? p.data : undefined;
  });
const chore = (b: unknown) => {
  const p = Chore.safeParse(b);
  return p.success ? p.data : undefined;
};
export const addChore = (stayId: string, body: CreateChoreInput) =>
  call(`/stays/${stayId}/chores`, { method: 'POST', body }, chore);
export const updateChore = (choreId: string, body: UpdateChoreInput) =>
  call(`/chores/${choreId}`, { method: 'PATCH', body }, chore);
export const removeChore = (choreId: string) =>
  call(`/chores/${choreId}`, { method: 'DELETE' }, () => true as const);
export const choreTurn = (choreId: string, action: 'complete' | 'skip', dueOn: string) =>
  call(`/chores/${choreId}/${action}`, { method: 'POST', body: { dueOn } }, chore);

/** Bills of a stay and UPI IDs (FR-HOME-02). */
export const fetchBills = (stayId: string) =>
  call(`/stays/${stayId}/bills`, {}, (b) => {
    const p = Bills.safeParse(b);
    return p.success ? p.data : undefined;
  });
const bill = (b: unknown) => {
  const p = Bill.safeParse(b);
  return p.success ? p.data : undefined;
};
export const addBill = (stayId: string, body: CreateBillInput) =>
  call(`/stays/${stayId}/bills`, { method: 'POST', body }, bill);
export const settleShare = (shareId: string) =>
  call(`/bill-shares/${shareId}/settle`, { method: 'POST' }, bill);
export const fetchUpiLink = (shareId: string) =>
  call(`/bill-shares/${shareId}/upi-link`, {}, (b) => {
    const p = UpiLink.safeParse(b);
    return p.success ? p.data.upiUri : undefined;
  });
const handle = (b: unknown) => {
  const p = PaymentHandle.safeParse(b);
  return p.success ? p.data.upiVpa : undefined;
};
export const fetchUpiId = () => call('/me/payment-handle', {}, handle);
export const saveUpiId = (upiVpa: string) =>
  call('/me/payment-handle', { method: 'PUT', body: { upiVpa } }, handle);
export const removeUpiId = () => call('/me/payment-handle', { method: 'DELETE' }, () => null);

/** Anonymous nudges to the home (FR-HOME-03). */
export const fetchNudges = (stayId: string) =>
  call(`/stays/${stayId}/nudges`, {}, (b) => {
    const p = Nudges.safeParse(b);
    return p.success ? p.data : undefined;
  });
export const sendNudge = (stayId: string, template: NudgeTemplate) =>
  call(`/stays/${stayId}/nudges`, { method: 'POST', body: { template } }, (b) => {
    const left = (b as { leftToday?: unknown } | null)?.leftToday;
    return typeof left === 'number' ? left : undefined;
  });

const replacement = (b: unknown) => {
  const p = CurrentReplacement.safeParse(b);
  return p.success ? p.data.data : undefined;
};
const replacementReq = (b: unknown) => {
  const p = ReplacementRequest.safeParse(b);
  return p.success ? p.data : undefined;
};
/** The stay's replacement request (FR-REPL-01..03). */
export const fetchReplacement = (stayId: string) =>
  call(`/stays/${stayId}/replacement`, {}, replacement);
export const startReplacement = (stayId: string, moveOutOn: string) =>
  call(`/stays/${stayId}/replacements`, { method: 'POST', body: { moveOutOn } }, replacementReq);
export const decideCandidate = (
  requestId: string,
  candidateId: string,
  verdict: 'approved' | 'rejected',
) =>
  call(
    `/replacements/${requestId}/approvals`,
    { method: 'POST', body: { candidateId, verdict } },
    replacementReq,
  );
/** Links the listing just made to the caller's own request, so candidates can like it. */
export const linkReplacementListing = (requestId: string, listingId: string) =>
  call(
    `/replacements/${requestId}/listing`,
    { method: 'PUT', body: { listingId } },
    replacementReq,
  );
export const cancelReplacement = (requestId: string) =>
  call(`/replacements/${requestId}/cancel`, { method: 'POST' }, done);

/** The home chat (FR-CHAT-10): newest first, a page at a time. */
export const fetchHomeChat = (stayId: string, cursor?: string) =>
  call(`/stays/${stayId}/chat${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, {}, (b) => {
    const p = HomeChatPage.safeParse(b);
    return p.success ? p.data : undefined;
  });

/** One message; a retry with the same ids is answered once. */
export const sendHomeMessage = (
  stayId: string,
  m: { clientId: string; key: string; body: string },
) =>
  call(
    `/stays/${stayId}/chat`,
    { method: 'POST', body: { clientId: m.clientId, body: m.body }, idempotencyKey: m.key },
    (b) => {
      const p = HomeMessage.safeParse(b);
      return p.success ? p.data : undefined;
    },
  );
