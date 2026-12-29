'use strict';

const {
  approveDispositionSchema,
  createCapaSchema,
  createInspectionPlanSchema,
  createInspectionSchema,
  createNcrSchema,
  createQualityHoldSchema,
  recordInspectionResultsSchema,
  resolveQualityHoldSchema,
  updateCapaSchema,
  updateInspectionPlanSchema,
  updateNcrSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const qmService = require('../application/qm.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./qmRouteHelpers');

async function registerQualityRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/quality/overview',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const overview = await qmService.getOverview({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, overview);
    }
  );

  fastify.get(
    '/quality/plans',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await qmService.listPlans({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/quality/plans/:id',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const plan = await qmService.getPlanById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        planId: request.params.id
      });
      reply.header('ETag', formatEtag(plan.version));
      return sendSuccess(reply, request, plan);
    }
  );

  fastify.post(
    '/quality/plans',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createInspectionPlanSchema })
      ]
    },
    async (request, reply) => {
      const created = await qmService.createPlan({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return sendCreated(reply, request, created);
    }
  );

  fastify.patch(
    '/quality/plans/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateInspectionPlanSchema })
      ]
    },
    async (request, reply) => {
      const updated = await qmService.updatePlan({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        planId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/quality/inspections',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await qmService.listInspections({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/quality/inspections/export',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const csv = await qmService.exportInspectionsCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {},
        context: requestMeta(request)
      });
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="quality-inspections.csv"');
      return reply.status(200).send(csv);
    }
  );

  fastify.get(
    '/quality/inspections/:id',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const inspection = await qmService.getInspectionById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        inspectionId: request.params.id
      });
      reply.header('ETag', formatEtag(inspection.version));
      return sendSuccess(reply, request, inspection);
    }
  );

  fastify.post(
    '/quality/inspections',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createInspectionSchema })]
    },
    async (request, reply) => {
      const created = await qmService.createInspection({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/quality/inspections/:id/results',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: recordInspectionResultsSchema })
      ]
    },
    async (request, reply) => {
      const evaluated = await qmService.recordInspectionResults({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        inspectionId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(evaluated.version));
      return sendSuccess(reply, request, evaluated);
    }
  );

  fastify.post(
    '/quality/inspections/:id/disposition',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: approveDispositionSchema })
      ]
    },
    async (request, reply) => {
      const decided = await qmService.approveDisposition({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        inspectionId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(decided.inspection.version));
      return sendSuccess(reply, request, decided);
    }
  );

  fastify.get(
    '/quality/inspections/:id/certificate',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const coa = await qmService.getCertificateOfAnalysis({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        inspectionId: request.params.id
      });
      return sendSuccess(reply, request, coa);
    }
  );

  fastify.get(
    '/quality/holds',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await qmService.listQualityHolds({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/quality/holds',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createQualityHoldSchema })]
    },
    async (request, reply) => {
      const hold = await qmService.createQualityHold({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(hold.version));
      return sendCreated(reply, request, hold);
    }
  );

  fastify.post(
    '/quality/holds/:id/resolve',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: resolveQualityHoldSchema })
      ]
    },
    async (request, reply) => {
      const resolved = await qmService.resolveQualityHold({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        holdId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(resolved.version));
      return sendSuccess(reply, request, resolved);
    }
  );

  fastify.get(
    '/quality/ncr',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await qmService.listNcrs({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/quality/ncr/:id',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const ncr = await qmService.getNcrById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        ncrId: request.params.id
      });
      reply.header('ETag', formatEtag(ncr.version));
      return sendSuccess(reply, request, ncr);
    }
  );

  fastify.post(
    '/quality/ncr',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createNcrSchema })]
    },
    async (request, reply) => {
      const created = await qmService.createNcr({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return sendCreated(reply, request, created);
    }
  );

  fastify.patch(
    '/quality/ncr/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateNcrSchema })
      ]
    },
    async (request, reply) => {
      const updated = await qmService.updateNcr({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        ncrId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/quality/capa',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await qmService.listCapas({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/quality/ncr/:id/capa',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createCapaSchema })
      ]
    },
    async (request, reply) => {
      const created = await qmService.createCapa({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        ncrId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return sendCreated(reply, request, created);
    }
  );

  fastify.patch(
    '/quality/capa/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateCapaSchema })
      ]
    },
    async (request, reply) => {
      const updated = await qmService.updateCapa({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        capaId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/quality/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await qmService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerQualityRoutes };
