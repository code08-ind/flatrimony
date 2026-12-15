/**
 * House agreements (v1.2; FR-HOME-04; docs/05 §8.20):
 *   GET  /v1/stays/{stayId}/agreements      every version, newest first (any member of the stay)
 *   POST /v1/stays/{stayId}/agreements      a new version; the writer signs it at once
 *   POST /v1/agreements/{agreementId}/sign  sign the latest version
 *
 * The notes are free text: contact details in them are hidden, as in chat. Logs carry ids only.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  checkMessage,
  CreateAgreementRequest,
  HouseAgreement,
  HouseAgreements,
} from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { AgreementRow, AgreementsRepository, AgreementStop } from './agreements-repository.js';

export interface AgreementsRoutesOptions {
  repo: AgreementsRepository;
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const AgreementParams = z.object({ agreementId: z.uuid() }).strict();
const writeLimit = { rateLimit: { bucket: 'agreements', limit: 30, windowMs: 60 * 60_000 } };

function stop(o: AgreementStop): never {
  if (o.status === 'not_found')
    throw new ApiError('not_found', { title: 'This agreement is not available' });
  throw new ApiError('move_in.not_active', {
    title: 'The stay is not active',
    detail: 'The house agreement is written and signed while you live there.',
  });
}

const shown = (a: AgreementRow): HouseAgreement => ({
  ...a,
  createdAt: a.createdAt.toISOString(),
  signatures: a.signatures.map((s) => ({ ...s, signedAt: s.signedAt.toISOString() })),
});

export const agreementsRoutes: FastifyPluginAsyncZod<AgreementsRoutesOptions> = async (
  app,
  opts,
) => {
  const { repo } = opts;

  app.get(
    '/stays/:stayId/agreements',
    {
      onRequest: app.requireUser,
      schema: { params: StayParams, response: { 200: HouseAgreements } },
    },
    async (req) => {
      const list = await repo.list(req.params.stayId, req.user!.id);
      if (!list) stop({ status: 'not_found' });
      return { data: list.map(shown) };
    },
  );

  app.post(
    '/stays/:stayId/agreements',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: {
        params: StayParams,
        body: CreateAgreementRequest,
        response: { 201: HouseAgreement },
      },
    },
    async (req, reply) => {
      const { terms } = req.body;
      const notes = terms.notes ? checkMessage(terms.notes, { early: true }).body : '';
      const out = await repo.create(req.params.stayId, req.user!.id, { ...terms, notes });
      if (out.status !== 'ok') stop(out);
      req.log.info(
        { stayId: req.params.stayId, version: out.agreement.version },
        'house agreement written',
      );
      return reply.code(201).send(shown(out.agreement));
    },
  );

  app.post(
    '/agreements/:agreementId/sign',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: AgreementParams, response: { 200: HouseAgreement } },
    },
    async (req) => {
      const out = await repo.sign(req.params.agreementId, req.user!.id);
      if (out.status === 'superseded')
        throw new ApiError('agreement.superseded', {
          title: 'A newer version exists',
          detail: 'Read and sign the latest version of the house agreement.',
        });
      if (out.status !== 'ok') stop(out);
      return shown(out.agreement);
    },
  );
};
