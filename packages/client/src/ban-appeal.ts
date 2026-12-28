/**
 * A banned member's appeal from the sign-in screen (docs/07 S5; docs/05 §8.13), on Android and the
 * website: the API emails a code to the address, and the code gives a ticket for this one appeal,
 * never a session.
 */
import type { MessageKey } from '@flatrimony/i18n';
import { AppealCreated, BanAppealVerified } from '@flatrimony/shared';

export type BanAppealFailure =
  'invalid' | 'rate_limited' | 'expired' | 'already' | 'network' | 'error';
export type BanAppealResult<T> = { ok: true; data: T } | { ok: false; failure: BanAppealFailure };

export const BAN_APPEAL_FAILURE_KEY: Record<BanAppealFailure, MessageKey> = {
  invalid: 'banAppeal.codeInvalid',
  rate_limited: 'banAppeal.tooMany',
  expired: 'banAppeal.expired',
  already: 'banAppeal.already',
  network: 'banAppeal.error',
  error: 'banAppeal.error',
};

/** `post` sends JSON to the API and rejects only when it cannot be reached. */
export function banAppealClient(
  post: (path: string, body: object) => Promise<{ status: number; body: unknown }>,
) {
  async function send<T>(
    path: string,
    body: object,
    parse?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
  ): Promise<BanAppealResult<T>> {
    let res: { status: number; body: unknown };
    try {
      res = await post(path, body);
    } catch {
      return { ok: false, failure: 'network' };
    }
    if (res.status >= 200 && res.status < 300) {
      if (!parse) return { ok: true, data: undefined as T };
      const parsed = parse.safeParse(res.body);
      return parsed.success ? { ok: true, data: parsed.data } : { ok: false, failure: 'error' };
    }
    if (res.status === 429) return { ok: false, failure: 'rate_limited' };
    const failures: Record<string, BanAppealFailure> = {
      'ban_appeal.code_invalid': 'invalid',
      'ban_appeal.ticket_expired': 'expired',
      'appeal.already_made': 'already',
    };
    const code = (res.body as { code?: string } | null)?.code ?? '';
    return { ok: false, failure: failures[code] ?? 'error' };
  }
  return {
    sendCode: (email: string) => send<void>('/ban-appeals/code', { email }),
    verify: (email: string, code: string) =>
      send('/ban-appeals/verify', { email, code }, BanAppealVerified),
    appeal: (ticket: string, message: string) =>
      send('/ban-appeals', { ticket, message }, AppealCreated),
  };
}
