/**
 * Reports, blocks and unmatching (docs/05 §8.13). Each answers ok or not; a report's details go
 * in the body only.
 */
import { randomUUID } from 'expo-crypto';
import { BlockList, MyReportList, type CreateReportInput } from '@flatrimony/shared';
import { api, NetworkError } from '../api';

async function ok(path: string, init: Parameters<typeof api>[1]): Promise<boolean> {
  try {
    const res = await api(path, init);
    return res.status >= 200 && res.status < 300;
  } catch (err) {
    if (err instanceof NetworkError) return false;
    throw err;
  }
}

/** One report; a retry with the same key never files it twice. */
export const sendReport = (r: CreateReportInput, key = randomUUID()) =>
  ok('/reports', { method: 'POST', body: r, idempotencyKey: key });

export const blockMember = (userId: string) => ok('/blocks', { method: 'POST', body: { userId } });

export const unblockMember = (userId: string) => ok(`/blocks/${userId}`, { method: 'DELETE' });

export const unmatch = (matchId: string) => ok(`/matches/${matchId}/unmatch`, { method: 'POST' });

export async function fetchBlocks() {
  try {
    const res = await api('/me/blocks');
    const parsed = BlockList.safeParse(res.body);
    return res.status === 200 && parsed.success ? parsed.data.data : null;
  } catch (err) {
    if (err instanceof NetworkError) return null;
    throw err;
  }
}

/** The member's own reports, newest first; null when they could not be loaded. */
export async function fetchReports() {
  try {
    const res = await api('/me/reports');
    const parsed = MyReportList.safeParse(res.body);
    return res.status === 200 && parsed.success ? parsed.data.data : null;
  } catch (err) {
    if (err instanceof NetworkError) return null;
    throw err;
  }
}
