/**
 * A banned member's appeal from the sign-in screen (docs/07 S5; docs/05 §8.13). The number stays in
 * memory (never in a URL); the API texts a code to it, and the code gives a ticket for this one
 * appeal, never a session.
 */
import { AppealCreated, BanAppealVerified } from '@flatrimony/shared';
import { api, NetworkError } from './api';

let pendingPhone: string | null = null;
export const setBanAppealPhone = (phone: string | null) => {
  pendingPhone = phone;
};
export const getBanAppealPhone = () => pendingPhone;

export type Failure = 'invalid' | 'rate_limited' | 'expired' | 'already' | 'network' | 'error';

async function post<T>(
  path: string,
  body: object,
  parse?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
): Promise<{ ok: true; data: T } | { ok: false; failure: Failure }> {
  try {
    const res = await api(path, { method: 'POST', body });
    if (res.status >= 200 && res.status < 300) {
      if (!parse) return { ok: true, data: undefined as T };
      const parsed = parse.safeParse(res.body);
      if (parsed.success) return { ok: true, data: parsed.data };
      return { ok: false, failure: 'error' };
    }
    const code = (res.body as { code?: string } | null)?.code;
    if (res.status === 429) return { ok: false, failure: 'rate_limited' };
    if (code === 'ban_appeal.code_invalid') return { ok: false, failure: 'invalid' };
    if (code === 'ban_appeal.ticket_expired') return { ok: false, failure: 'expired' };
    if (code === 'appeal.already_made') return { ok: false, failure: 'already' };
    return { ok: false, failure: 'error' };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, failure: 'network' };
    throw err;
  }
}

export const sendBanAppealCode = (phone: string) => post<void>('/ban-appeals/code', { phone });
export const verifyBanAppealCode = (phone: string, code: string) =>
  post('/ban-appeals/verify', { phone, code }, BanAppealVerified);
export const sendBanAppeal = (ticket: string, message: string) =>
  post('/ban-appeals', { ticket, message }, AppealCreated);
