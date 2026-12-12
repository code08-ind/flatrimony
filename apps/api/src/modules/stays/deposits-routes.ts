/**
 * Deposit shares (v1.1; FR-MOVE-03; docs/05 §8.17):
 *   GET  /v1/stays/{stayId}/deposit-shares               every share (any member of the stay)
 *   PUT  /v1/stays/{stayId}/deposit-shares               record every share at once
 *   POST /v1/stays/{stayId}/deposit-shares/acknowledge   the caller says their share is right
 *
 * "Paid to" is free text (a name, "the landlord"): contact details in it are hidden, as in chat.
 * Logs carry ids and counts only, never amounts.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { checkMessage, DepositShares, PutDepositSharesRequest } from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { DepositShareRow, DepositsRepository, DepositStop } from './deposits-repository.js';

export interface DepositsRoutesOptions {
  repo: DepositsRepository;
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const writeLimit = { rateLimit: { bucket: 'deposits', limit: 30, windowMs: 60 * 60_000 } };

function stop(o: DepositStop): never {
  if (o.status === 'not_found')
    throw new ApiError('not_found', { title: 'This stay is not available' });
  throw new ApiError('move_in.not_active', {
    title: 'The stay is not active',
    detail: 'Deposits are recorded while you live there, after everyone confirmed the stay.',
  });
}

const shown = (shares: DepositShareRow[]): DepositShares => ({
  data: shares.map((s) => ({ ...s, recordedAt: s.recordedAt.toISOString() })),
  allAcknowledged: shares.length > 0 && shares.every((s) => s.acknowledged),
});

export const depositsRoutes: FastifyPluginAsyncZod<DepositsRoutesOptions> = async (app, opts) => {
  const { repo } = opts;

  app.get(
    '/stays/:stayId/deposit-shares',
    {
      onRequest: app.requireUser,
      schema: { params: StayParams, response: { 200: DepositShares } },
    },
    async (req) => {
      const shares = await repo.list(req.params.stayId, req.user!.id);
      if (!shares) stop({ status: 'not_found' });
      return shown(shares);
    },
  );

  app.put(
    '/stays/:stayId/deposit-shares',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: {
        params: StayParams,
        body: PutDepositSharesRequest,
        response: { 200: DepositShares },
      },
    },
    async (req) => {
      const shares = req.body.shares.map((s) => ({
        ...s,
        paidTo: checkMessage(s.paidTo, { early: true }).body,
      }));
      const out = await repo.put(req.params.stayId, req.user!.id, shares);
      if (out.status === 'not_member')
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            {
              path: `body.shares.${out.index}.userId`,
              code: 'not_member',
              message: 'Each share is for a different member living there',
            },
          ],
        });
      if (out.status !== 'ok') stop(out);
      req.log.info({ stayId: req.params.stayId, shares: shares.length }, 'deposit shares recorded');
      return shown(out.shares);
    },
  );

  app.post(
    '/stays/:stayId/deposit-shares/acknowledge',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: StayParams, response: { 200: DepositShares } },
    },
    async (req) => {
      const out = await repo.acknowledge(req.params.stayId, req.user!.id);
      if (out.status === 'no_share')
        throw new ApiError('not_found', { title: 'No deposit share recorded for you yet' });
      if (out.status !== 'ok') stop(out);
      return shown(out.shares);
    },
  );
};
