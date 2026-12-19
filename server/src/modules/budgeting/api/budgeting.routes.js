'use strict';

const {
  activateBudgetVersionSchema,
  archiveRestoreBudgetSchema,
  budgetListQuerySchema,
  budgetVarianceQuerySchema,
  checkOrConsumeBudgetSchema,
  createBudgetControlPolicySchema,
  createBudgetForecastSchema,
  createBudgetRevisionSchema,
  createBudgetSchema,
  decideBudgetVersionSchema,
  submitBudgetVersionSchema,
  updateBudgetControlPolicySchema,
  updateBudgetVersionSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const budgetingService = require('../application/budgeting.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./budgetingRouteHelpers');

async function registerBudgetingRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // Control Policies
  fastify.get(
    '/budgeting/policies',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await budgetingService.listPolicies({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/budgeting/policies',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createBudgetControlPolicySchema })
      ]
    },
    async (request, reply) => {
      const created = await budgetingService.createPolicy({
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
    '/budgeting/policies/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateBudgetControlPolicySchema })
      ]
    },
    async (request, reply) => {
      const updated = await budgetingService.updatePolicy({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        policyId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  // Budgets & Versions
  fastify.get(
    '/budgeting/budgets',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ query: budgetListQuerySchema })]
    },
    async (request, reply) => {
      const rows = await budgetingService.listBudgets({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/budgeting/budgets',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createBudgetSchema })]
    },
    async (request, reply) => {
      const created = await budgetingService.createBudget({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: {
          ...request.body,
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      if (created?.budget?.version) reply.header('ETag', formatEtag(created.budget.version));
      return created.replayed
        ? sendSuccess(reply, request, created)
        : sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/budgeting/budgets/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const detail = await budgetingService.getBudgetById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        budgetId: request.params.id
      });
      reply.header('ETag', formatEtag(detail.version));
      return sendSuccess(reply, request, detail);
    }
  );

  fastify.post(
    '/budgeting/budgets/:id/revisions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createBudgetRevisionSchema })
      ]
    },
    async (request, reply) => {
      const created = await budgetingService.createBudgetRevision({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        budgetId: request.params.id,
        payload: {
          ...request.body,
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/budgeting/budgets/:id/archive',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: archiveRestoreBudgetSchema })
      ]
    },
    async (request, reply) => {
      const updated = await budgetingService.archiveOrRestoreBudget({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        budgetId: request.params.id,
        archive: true,
        payload: { expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/budgeting/budgets/:id/restore',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: archiveRestoreBudgetSchema })
      ]
    },
    async (request, reply) => {
      const updated = await budgetingService.archiveOrRestoreBudget({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        budgetId: request.params.id,
        archive: false,
        payload: { expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.patch(
    '/budgeting/versions/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateBudgetVersionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await budgetingService.updateBudgetVersion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        versionId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/budgeting/versions/:id/submit',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: submitBudgetVersionSchema })
      ]
    },
    async (request, reply) => {
      const submitted = await budgetingService.submitBudgetVersion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        versionId: request.params.id,
        payload: { expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(submitted.version));
      return sendSuccess(reply, request, submitted);
    }
  );

  fastify.post(
    '/budgeting/versions/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideBudgetVersionSchema })
      ]
    },
    async (request, reply) => {
      const decided = await budgetingService.decideBudgetVersion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        versionId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(decided.version));
      return sendSuccess(reply, request, decided);
    }
  );

  fastify.post(
    '/budgeting/versions/:id/activate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: activateBudgetVersionSchema })
      ]
    },
    async (request, reply) => {
      const activated = await budgetingService.activateBudgetVersion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        versionId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, activated);
    }
  );

  // Threshold Check / Consumption, Variance Analysis & Scenario Forecasts
  fastify.get(
    '/budgeting/consumptions',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await budgetingService.listConsumptions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/budgeting/check',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: checkOrConsumeBudgetSchema })
      ]
    },
    async (request, reply) => {
      const result = await budgetingService.checkOrConsumeBudget({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: {
          ...request.body,
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.get(
    '/budgeting/variance',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: budgetVarianceQuerySchema })
      ]
    },
    async (request, reply) => {
      const report = await budgetingService.getVarianceAnalysis({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, report);
    }
  );

  fastify.get(
    '/budgeting/variance/export',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: budgetVarianceQuerySchema })
      ]
    },
    async (request, reply) => {
      const exported = await budgetingService.exportVarianceCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query,
        context: requestMeta(request)
      });
      reply.header('Content-Type', exported.contentType);
      reply.header('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return reply.code(200).send(exported.csv);
    }
  );

  fastify.get(
    '/budgeting/forecasts',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await budgetingService.listForecasts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/budgeting/forecasts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createBudgetForecastSchema })
      ]
    },
    async (request, reply) => {
      const created = await budgetingService.createForecast({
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
    '/budgeting/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await budgetingService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerBudgetingRoutes };
