import { describe, expect, it } from 'vitest';
import {
  AddMoveInItemRequest,
  PutDepositSharesRequest,
  FlagPassportItemRequest,
  LeaveStayRequest,
  ReferenceRequest,
  StartStayRequest,
  SubmitConfirmationsRequest,
} from './index.js';

const id = '00000000-0000-4000-8000-000000000001';

describe('stays and the Passport (FR-PASS-02..06)', () => {
  it('a stay starts on a date, a member leaves on a date', () => {
    expect(StartStayRequest.safeParse({ matchId: id, startedOn: '2026-12-12' }).success).toBe(true);
    expect(StartStayRequest.safeParse({ matchId: id, startedOn: '12/12/2026' }).success).toBe(
      false,
    );
    expect(LeaveStayRequest.safeParse({ leftOn: '2026-12-12', extra: 1 }).success).toBe(false);
  });

  it('confirmations name a person, a tag and a verdict', () => {
    expect(
      SubmitConfirmationsRequest.safeParse({
        confirmations: [{ toUserId: id, tagId: 'tidy', verdict: 'confirmed' }],
      }).success,
    ).toBe(true);
    expect(
      SubmitConfirmationsRequest.safeParse({
        confirmations: [{ toUserId: id, tagId: 'tidy', verdict: 'maybe' }],
      }).success,
    ).toBe(false);
  });

  it('a reference is 20–500 characters after trimming', () => {
    expect(ReferenceRequest.safeParse({ toUserId: id, body: '   too short   ' }).success).toBe(
      false,
    );
    expect(
      ReferenceRequest.parse({ toUserId: id, body: '  Kind, tidy and always on time.  ' }).body,
    ).toBe('Kind, tidy and always on time.');
    expect(ReferenceRequest.safeParse({ toUserId: id, body: 'x'.repeat(501) }).success).toBe(false);
  });

  it('a flag is unfair or abusive; blank details are dropped', () => {
    expect(FlagPassportItemRequest.parse({ reason: 'unfair', details: '   ' })).toEqual({
      reason: 'unfair',
    });
    expect(
      FlagPassportItemRequest.parse({ reason: 'abusive', details: ' Never happened ' }),
    ).toEqual({
      reason: 'abusive',
      details: 'Never happened',
    });
    expect(FlagPassportItemRequest.safeParse({ reason: 'mean' }).success).toBe(false);
  });

  it('a move-in photo has a room (1–40), an optional note, a time and maybe a place', () => {
    const base = { storageKey: 'k', roomLabel: ' Kitchen ', takenAt: '2026-12-12T10:00:00.000Z' };
    expect(AddMoveInItemRequest.parse({ ...base, note: '  ' })).toEqual({
      ...base,
      roomLabel: 'Kitchen',
    });
    expect(AddMoveInItemRequest.parse({ ...base, note: ' Crack ' }).note).toBe('Crack');
    expect(AddMoveInItemRequest.safeParse({ ...base, roomLabel: 'x'.repeat(41) }).success).toBe(
      false,
    );
    expect(
      AddMoveInItemRequest.safeParse({ ...base, location: { lat: 28.5, lng: 77.1 } }).success,
    ).toBe(true);
  });

  it('deposit shares: whole rupees within bounds, paid to someone named', () => {
    const share = { userId: id, amountInr: 25000, paidTo: ' The owner ' };
    expect(PutDepositSharesRequest.parse({ shares: [share] }).shares[0]!.paidTo).toBe('The owner');
    expect(PutDepositSharesRequest.safeParse({ shares: [] }).success).toBe(false);
    expect(
      PutDepositSharesRequest.safeParse({ shares: [{ ...share, amountInr: 10.5 }] }).success,
    ).toBe(false);
    expect(
      PutDepositSharesRequest.safeParse({ shares: [{ ...share, amountInr: 5_000_001 }] }).success,
    ).toBe(false);
  });
});
