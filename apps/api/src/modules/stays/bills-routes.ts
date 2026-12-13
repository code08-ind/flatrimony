/**
 * Bills and UPI IDs (v1.2; FR-HOME-02; docs/05 §8.20):
 *   GET    /v1/stays/{stayId}/bills             bills, newest first, and the caller's balance
 *   POST   /v1/stays/{stayId}/bills             record one (equal or custom split)
 *   GET    /v1/bill-shares/{shareId}/upi-link   the debtor's UPI link to pay the payer
 *   POST   /v1/bill-shares/{shareId}/settle     settled, by the debtor or the payer
 *   GET    /v1/me/payment-handle                the caller's own UPI ID
 *   PUT    /v1/me/payment-handle                save it (encrypted at rest)
 *   DELETE /v1/me/payment-handle                remove it
 *
 * Logs carry ids and counts only: never amounts, titles or UPI IDs.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  Bill,
  Bills,
  checkMessage,
  CreateBillRequest,
  PaymentHandle,
  PutPaymentHandleRequest,
  UpiLink,
} from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { BillRow, BillsRepository, BillStop } from './bills-repository.js';

export interface BillsRoutesOptions {
  repo: BillsRepository;
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const ShareParams = z.object({ shareId: z.uuid() }).strict();
const writeLimit = { rateLimit: { bucket: 'bills', limit: 120, windowMs: 60 * 60_000 } };

function stop(o: BillStop): never {
  if (o.status === 'not_found')
    throw new ApiError('not_found', { title: 'This bill is not available' });
  if (o.status === 'not_active')
    throw new ApiError('move_in.not_active', {
      title: 'The stay is not active',
      detail: 'Bills are shared while you live there.',
    });
  throw new ApiError('validation.failed', {
    title: 'Validation failed',
    errors: [{ path: o.path, code: 'not_member', message: 'Only members living there' }],
  });
}

const shown = (b: BillRow): Bill => ({
  ...b,
  createdAt: b.createdAt.toISOString(),
  shares: b.shares.map((s) => ({ ...s, settledAt: s.settledAt?.toISOString() ?? null })),
});

export const billsRoutes: FastifyPluginAsyncZod<BillsRoutesOptions> = async (app, opts) => {
  const { repo } = opts;

  app.get(
    '/stays/:stayId/bills',
    { onRequest: app.requireUser, schema: { params: StayParams, response: { 200: Bills } } },
    async (req) => {
      const out = await repo.list(req.params.stayId, req.user!.id);
      if (!out) stop({ status: 'not_found' });
      return {
        data: out.bills.map(shown),
        youOwePaise: out.youOwe,
        owedToYouPaise: out.owedToYou,
      };
    },
  );

  app.post(
    '/stays/:stayId/bills',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: StayParams, body: CreateBillRequest, response: { 201: Bill } },
    },
    async (req, reply) => {
      const out = await repo.create(req.params.stayId, req.user!.id, {
        ...req.body,
        title: checkMessage(req.body.title, { early: true }).body,
      });
      if (out.status !== 'ok') stop(out);
      req.log.info(
        { stayId: req.params.stayId, billId: out.bill.id, shares: out.bill.shares.length },
        'bill recorded',
      );
      return reply.code(201).send(shown(out.bill));
    },
  );

  app.get(
    '/bill-shares/:shareId/upi-link',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: ShareParams, response: { 200: UpiLink } },
    },
    async (req) => {
      const out = await repo.upiLink(req.params.shareId, req.user!.id);
      if (out.status === 'no_upi')
        throw new ApiError('bill.no_upi', {
          title: 'No UPI ID yet',
          detail: 'Ask whoever paid to add their UPI ID in Bills, or pay them another way.',
        });
      if (out.status === 'settled')
        throw new ApiError('bill.settled', { title: 'This share is already settled' });
      if (out.status !== 'ok') stop(out);
      return { upiUri: out.uri };
    },
  );

  app.post(
    '/bill-shares/:shareId/settle',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: ShareParams, response: { 200: Bill } },
    },
    async (req) => {
      const out = await repo.settle(req.params.shareId, req.user!.id);
      if (out.status !== 'ok') stop(out);
      return shown(out.bill);
    },
  );

  app.get(
    '/me/payment-handle',
    { onRequest: app.requireUser, schema: { response: { 200: PaymentHandle } } },
    async (req) => ({ upiVpa: await repo.getHandle(req.user!.id) }),
  );

  app.put(
    '/me/payment-handle',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { body: PutPaymentHandleRequest, response: { 200: PaymentHandle } },
    },
    async (req) => {
      await repo.putHandle(req.user!.id, req.body.upiVpa);
      return { upiVpa: req.body.upiVpa };
    },
  );

  app.delete(
    '/me/payment-handle',
    { onRequest: app.requireUser, config: writeLimit },
    async (req, reply) => {
      await repo.deleteHandle(req.user!.id);
      return reply.code(204).send();
    },
  );
};
