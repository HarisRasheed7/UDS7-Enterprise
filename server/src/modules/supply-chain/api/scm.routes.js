'use strict';

const {
  convertRecommendationSchema,
  createReplenishmentPolicySchema,
  createReplenishmentRunSchema,
  createSupplyRiskSchema,
  decideReplenishmentRunSchema,
  evaluateSupplierScorecardSchema,
  scanSupplyRisksSchema,
  updateReplenishmentPolicySchema,
  updateSupplyRiskSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const scmService = require('../application/scm.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./scmRouteHelpers');

async function registerScmRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/scm/overview',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const overview = await scmService.getOverview({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, overview);
    }
  );

  fastify.get(
    '/scm/policies',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await scmService.listPolicies({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/scm/policies',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createReplenishmentPolicySchema })
      ]
    },
    async (request, reply) => {
      const created = await scmService.createPolicy({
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
    '/scm/policies/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateReplenishmentPolicySchema })
      ]
    },
    async (request, reply) => {
      const updated = await scmService.updatePolicy({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        policyId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/scm/replenishment-runs',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await scmService.listRuns({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/scm/replenishment-runs/:id',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const run = await scmService.getRunById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id
      });
      reply.header('ETag', formatEtag(run.version));
      return sendSuccess(reply, request, run);
    }
  );

  fastify.post(
    '/scm/replenishment-runs',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createReplenishmentRunSchema })
      ]
    },
    async (request, reply) => {
      const run = await scmService.createReplenishmentRun({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(run.version));
      return sendCreated(reply, request, run);
    }
  );

  fastify.post(
    '/scm/replenishment-runs/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideReplenishmentRunSchema })
      ]
    },
    async (request, reply) => {
      const decided = await scmService.decideRun({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(decided.version));
      return sendSuccess(reply, request, decided);
    }
  );

  fastify.get(
    '/scm/replenishment-runs/:id/export',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const csv = await scmService.exportRunCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id,
        context: requestMeta(request)
      });
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="scm-replenishment-run.csv"');
      return reply.status(200).send(csv);
    }
  );

  fastify.post(
    '/scm/recommendations/:id/convert',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: convertRecommendationSchema })
      ]
    },
    async (request, reply) => {
      const result = await scmService.convertRecommendation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        recommendationId: request.params.id,
        payload: request.body || {},
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.get(
    '/scm/supplier-scorecards',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await scmService.listSupplierScorecards({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/scm/supplier-scorecards/evaluate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: evaluateSupplierScorecardSchema })
      ]
    },
    async (request, reply) => {
      const created = await scmService.evaluateSupplierScorecard({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/scm/risks',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await scmService.listSupplyRisks({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/scm/risks',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createSupplyRiskSchema })]
    },
    async (request, reply) => {
      const created = await scmService.createSupplyRisk({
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
    '/scm/risks/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateSupplyRiskSchema })
      ]
    },
    async (request, reply) => {
      const updated = await scmService.updateSupplyRisk({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        riskId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/scm/risks/scan',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: scanSupplyRisksSchema })]
    },
    async (request, reply) => {
      const summary = await scmService.scanSupplyRisks({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, summary);
    }
  );

  fastify.get(
    '/scm/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await scmService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerScmRoutes };
