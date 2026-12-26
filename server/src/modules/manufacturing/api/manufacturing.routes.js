'use strict';

const {
  cancelProductionOrderSchema,
  completeOrderOperationSchema,
  convertMrpSuggestionSchema,
  createProductionOrderSchema,
  createReworkRequestSchema,
  createRoutingSchema,
  createWorkCenterSchema,
  decideProductionOrderSchema,
  issueMaterialsSchema,
  recordProductionOutputSchema,
  runMrpSchema,
  substituteMaterialLineSchema,
  upsertMfgControlSettingsSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const manufacturingService = require('../application/manufacturing.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./mfgRouteHelpers');

async function registerManufacturingRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // Control Settings, Work Centers & Routings
  fastify.get(
    '/manufacturing/control-settings',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const data = await manufacturingService.getControlSettings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.put(
    '/manufacturing/control-settings',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: upsertMfgControlSettingsSchema })
      ]
    },
    async (request, reply) => {
      const saved = await manufacturingService.upsertControlSettings({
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

  fastify.get(
    '/manufacturing/work-centers',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await manufacturingService.listWorkCenters({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/manufacturing/work-centers',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createWorkCenterSchema })]
    },
    async (request, reply) => {
      const created = await manufacturingService.createWorkCenter({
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
    '/manufacturing/routings',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await manufacturingService.listRoutings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/manufacturing/routings',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createRoutingSchema })]
    },
    async (request, reply) => {
      const created = await manufacturingService.createRouting({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  // Production Orders & Shop-Floor Execution
  fastify.get(
    '/manufacturing/orders',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await manufacturingService.listProductionOrders({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/manufacturing/orders/:id',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const order = await manufacturingService.getProductionOrderById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id
      });
      reply.header('ETag', formatEtag(order.version));
      return sendSuccess(reply, request, order);
    }
  );

  fastify.post(
    '/manufacturing/orders',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createProductionOrderSchema })
      ]
    },
    async (request, reply) => {
      const created = await manufacturingService.createProductionOrder({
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
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/manufacturing/orders/:id/submit',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const submitted = await manufacturingService.submitProductionOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id,
        payload: {
          ...(request.body || {}),
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(submitted.version));
      return sendSuccess(reply, request, submitted);
    }
  );

  fastify.post(
    '/manufacturing/orders/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideProductionOrderSchema })
      ]
    },
    async (request, reply) => {
      const decided = await manufacturingService.decideProductionOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id,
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
    '/manufacturing/orders/:id/materials/:lineId/substitute',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: substituteMaterialLineSchema })
      ]
    },
    async (request, reply) => {
      const updated = await manufacturingService.substituteMaterialLine({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id,
        materialLineId: request.params.lineId,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/manufacturing/orders/:id/issue-materials',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: issueMaterialsSchema })
      ]
    },
    async (request, reply) => {
      const updated = await manufacturingService.issueMaterials({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/manufacturing/orders/:id/operations/:opId/complete',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: completeOrderOperationSchema })
      ]
    },
    async (request, reply) => {
      const updated = await manufacturingService.completeOperation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id,
        operationId: request.params.opId,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/manufacturing/orders/:id/rework',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createReworkRequestSchema })
      ]
    },
    async (request, reply) => {
      const updated = await manufacturingService.createReworkRequest({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/manufacturing/orders/:id/record-output',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: recordProductionOutputSchema })
      ]
    },
    async (request, reply) => {
      const updated = await manufacturingService.recordProductionOutput({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/manufacturing/orders/:id/cancel',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: cancelProductionOrderSchema })
      ]
    },
    async (request, reply) => {
      const cancelled = await manufacturingService.cancelProductionOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        orderId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, cancelled);
    }
  );

  // MRP Planning Runs & Controlled Conversion
  fastify.get(
    '/manufacturing/mrp/runs',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await manufacturingService.listMrpRuns({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/manufacturing/mrp/runs/:id',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const run = await manufacturingService.getMrpRunById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id
      });
      return sendSuccess(reply, request, run);
    }
  );

  fastify.post(
    '/manufacturing/mrp/runs',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: runMrpSchema })]
    },
    async (request, reply) => {
      const created = await manufacturingService.runMrp({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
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
    '/manufacturing/mrp/suggestions/:id/convert',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: convertMrpSuggestionSchema })
      ]
    },
    async (request, reply) => {
      const converted = await manufacturingService.convertMrpSuggestion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        suggestionId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, converted);
    }
  );

  fastify.get(
    '/manufacturing/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const events = await manufacturingService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, events);
    }
  );
}

module.exports = { registerManufacturingRoutes };
