'use strict';

const {
  createExpenseAdvanceSchema,
  createExpenseCategorySchema,
  createExpenseClaimSchema,
  createExpenseCostCenterSchema,
  createExpenseReimbursementSchema,
  decideExpenseClaimSchema,
  expenseClaimListQuerySchema,
  expenseListPaginationSchema,
  postExpenseClaimSchema,
  recallResubmitExpenseClaimSchema,
  reverseExpenseAdvanceSchema,
  reverseExpenseClaimSchema,
  reverseExpenseReimbursementSchema,
  submitExpenseClaimSchema,
  updateExpenseCategorySchema,
  updateExpenseClaimSchema,
  updateExpenseCostCenterSchema,
  upsertExpenseControlSettingsSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const expenseService = require('../application/expense.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./expenseRouteHelpers');

async function registerExpenseRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // Control Settings
  fastify.get(
    '/expenses/settings',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const settings = await expenseService.getControlSettings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      if (settings) reply.header('ETag', formatEtag(settings.version));
      return sendSuccess(reply, request, settings);
    }
  );

  fastify.put(
    '/expenses/settings',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: upsertExpenseControlSettingsSchema })
      ]
    },
    async (request, reply) => {
      const saved = await expenseService.upsertControlSettings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(saved.version));
      return sendSuccess(reply, request, saved);
    }
  );

  // Cost Centers / Projects
  fastify.get(
    '/expenses/cost-centers',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await expenseService.listCostCenters({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/expenses/cost-centers',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createExpenseCostCenterSchema })
      ]
    },
    async (request, reply) => {
      const created = await expenseService.createCostCenter({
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
    '/expenses/cost-centers/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateExpenseCostCenterSchema })
      ]
    },
    async (request, reply) => {
      const updated = await expenseService.updateCostCenter({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        costCenterId: request.params.id,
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

  // Expense Categories
  fastify.get(
    '/expenses/categories',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await expenseService.listCategories({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/expenses/categories',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createExpenseCategorySchema })
      ]
    },
    async (request, reply) => {
      const created = await expenseService.createCategory({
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
    '/expenses/categories/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateExpenseCategorySchema })
      ]
    },
    async (request, reply) => {
      const updated = await expenseService.updateCategory({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        categoryId: request.params.id,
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

  // Expense Claims
  fastify.get(
    '/expenses/claims',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: expenseClaimListQuerySchema })
      ]
    },
    async (request, reply) => {
      const rows = await expenseService.listClaims({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/expenses/claims',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createExpenseClaimSchema })]
    },
    async (request, reply) => {
      const created = await expenseService.createClaim({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: {
          ...request.body,
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return created.replayed
        ? sendSuccess(reply, request, created)
        : sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/expenses/claims/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const detail = await expenseService.getClaimById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        claimId: request.params.id
      });
      reply.header('ETag', formatEtag(detail.version));
      return sendSuccess(reply, request, detail);
    }
  );

  fastify.patch(
    '/expenses/claims/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateExpenseClaimSchema })
      ]
    },
    async (request, reply) => {
      const updated = await expenseService.updateClaim({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        claimId: request.params.id,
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

  fastify.post(
    '/expenses/claims/:id/submit',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: submitExpenseClaimSchema })
      ]
    },
    async (request, reply) => {
      const submitted = await expenseService.submitClaim({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        claimId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(submitted.version));
      return sendSuccess(reply, request, submitted);
    }
  );

  fastify.post(
    '/expenses/claims/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideExpenseClaimSchema })
      ]
    },
    async (request, reply) => {
      const decided = await expenseService.decideClaim({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        claimId: request.params.id,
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
    '/expenses/claims/:id/recall',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: recallResubmitExpenseClaimSchema })
      ]
    },
    async (request, reply) => {
      const recalled = await expenseService.recallForResubmission({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        claimId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(recalled.version));
      return sendSuccess(reply, request, recalled);
    }
  );

  fastify.post(
    '/expenses/claims/:id/post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: postExpenseClaimSchema })
      ]
    },
    async (request, reply) => {
      const posted = await expenseService.postClaim({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        claimId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(posted.version));
      return sendSuccess(reply, request, posted);
    }
  );

  fastify.post(
    '/expenses/claims/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseExpenseClaimSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await expenseService.reverseClaim({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        claimId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(reversed.version));
      return sendSuccess(reply, request, reversed);
    }
  );

  // Employee Advances
  fastify.get(
    '/expenses/advances',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: expenseListPaginationSchema })
      ]
    },
    async (request, reply) => {
      const rows = await expenseService.listAdvances({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/expenses/advances',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createExpenseAdvanceSchema })
      ]
    },
    async (request, reply) => {
      const created = await expenseService.createAdvance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: {
          ...request.body,
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return created.replayed
        ? sendSuccess(reply, request, created)
        : sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/expenses/advances/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseExpenseAdvanceSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await expenseService.reverseAdvance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        advanceId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(reversed.version));
      return sendSuccess(reply, request, reversed);
    }
  );

  // Reimbursements
  fastify.get(
    '/expenses/reimbursements',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: expenseListPaginationSchema })
      ]
    },
    async (request, reply) => {
      const rows = await expenseService.listReimbursements({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/expenses/reimbursements',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createExpenseReimbursementSchema })
      ]
    },
    async (request, reply) => {
      const result = await expenseService.createReimbursement({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: {
          ...request.body,
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      return result.replayed
        ? sendSuccess(reply, request, result)
        : sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/expenses/reimbursements/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseExpenseReimbursementSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await expenseService.reverseReimbursement({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        reimbursementId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, reversed);
    }
  );

  // GL Reconciliation & Audit Trail
  fastify.get(
    '/expenses/reconcile',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const report = await expenseService.reconcileExpensesToGl({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, report);
    }
  );

  fastify.get(
    '/expenses/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await expenseService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerExpenseRoutes };
