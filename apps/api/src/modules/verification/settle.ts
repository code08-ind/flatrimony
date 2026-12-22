/**
 * Fetching a DigiLocker session's result from the provider and recording it (docs/05 §8.4). Used
 * by the webhook (providers that send one) and by the status route (providers that are polled,
 * `pollsResult`). Never logs the identity.
 */
import { istToday } from '../me/routes.js';
import { DigiLockerUnavailable, type DigiLockerProvider } from './provider.js';
import type { VerificationRepository } from './repository.js';

interface Log {
  warn(obj: object, msg: string): void;
  info(obj: object, msg: string): void;
}

/** `unavailable`: the provider could not be asked just now; try again later. */
export async function settleAttempt(opts: {
  repo: VerificationRepository;
  provider: DigiLockerProvider;
  attempt: { id: string };
  providerRef: string;
  now: () => number;
  log: Log;
}): Promise<'pending' | 'decided' | 'unavailable'> {
  const { repo, provider, attempt, log } = opts;
  let result;
  try {
    result = await provider.result(opts.providerRef);
  } catch (err) {
    if (err instanceof DigiLockerUnavailable) {
      log.warn({ err: err.message }, 'digilocker result fetch failed');
      return 'unavailable';
    }
    throw err;
  }
  if (!result || result.state === 'pending') return 'pending';

  if (result.state === 'failed') {
    await repo.fail(attempt.id, result.reason);
    log.info(
      { verificationId: attempt.id, status: 'failed', failureCode: result.reason },
      'verification finished',
    );
    return 'decided';
  }
  const outcome = await repo.complete(attempt.id, result.identity, {
    today: istToday(opts.now()),
  });
  log.info(
    {
      verificationId: attempt.id,
      status: outcome.status,
      ...(outcome.status === 'failed' ? { failureCode: outcome.failureCode } : {}),
      ...(outcome.status === 'verified' && outcome.categoryChanged
        ? { categoryChanged: true }
        : {}),
    },
    'verification finished',
  );
  return 'decided';
}
