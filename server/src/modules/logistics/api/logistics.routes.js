'use strict';

const {
  addTrackingEventSchema,
  cancelShipmentSchema,
  carrierRetrySchema,
  createCarrierSchema,
  createRouteSchema,
  createShipmentSchema,
  dispatchShipmentSchema,
  handoffReturnSchema,
  pickPackShipmentSchema,
  recordPodSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const logService = require('../application/log.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./logRouteHelpers');

async function registerLogisticsRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/logistics/overview',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const overview = await logService.getOverview({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, overview);
    }
  );

  fastify.get(
    '/logistics/carriers',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await logService.listCarriers({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/logistics/carriers',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createCarrierSchema })]
    },
    async (request, reply) => {
      const created = await logService.createCarrier({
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
    '/logistics/routes',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await logService.listRoutes({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/logistics/routes',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createRouteSchema })]
    },
    async (request, reply) => {
      const created = await logService.createRoute({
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
    '/logistics/shipments',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await logService.listShipments({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/logistics/shipments/export',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const csv = await logService.exportShipmentsCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {},
        context: requestMeta(request)
      });
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="logistics-shipments.csv"');
      return reply.status(200).send(csv);
    }
  );

  fastify.get(
    '/logistics/shipments/:id',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })]
    },
    async (request, reply) => {
      const sh = await logService.getShipmentById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        shipmentId: request.params.id
      });
      reply.header('ETag', formatEtag(sh.version));
      return sendSuccess(reply, request, sh);
    }
  );

  fastify.post(
    '/logistics/shipments',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createShipmentSchema })]
    },
    async (request, reply) => {
      const created = await logService.createShipment({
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
    '/logistics/shipments/:id/pick-pack',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: pickPackShipmentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await logService.pickPackShipment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        shipmentId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/logistics/shipments/:id/dispatch',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: dispatchShipmentSchema })
      ]
    },
    async (request, reply) => {
      const dispatched = await logService.dispatchShipment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        shipmentId: request.params.id,
        payload: request.body || {},
        expectedVersion: extractExpectedVersion(request),
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(dispatched.version));
      return sendSuccess(reply, request, dispatched);
    }
  );

  fastify.post(
    '/logistics/shipments/:id/carrier-retry',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: carrierRetrySchema })
      ]
    },
    async (request, reply) => {
      const updated = await logService.retryCarrierDispatch({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        shipmentId: request.params.id,
        payload: request.body || {},
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/logistics/shipments/:id/tracking-events',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: addTrackingEventSchema })
      ]
    },
    async (request, reply) => {
      const updated = await logService.addTrackingEvent({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        shipmentId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/logistics/shipments/:id/pod',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: recordPodSchema })
      ]
    },
    async (request, reply) => {
      const updated = await logService.recordProofOfDelivery({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        shipmentId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/logistics/shipments/:id/handoff-return',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: handoffReturnSchema })
      ]
    },
    async (request, reply) => {
      const res = await logService.handoffFailedDeliveryToReturn({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        shipmentId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, res);
    }
  );

  fastify.post(
    '/logistics/shipments/:id/cancel',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: cancelShipmentSchema })
      ]
    },
    async (request, reply) => {
      const cancelled = await logService.cancelShipment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        shipmentId: request.params.id,
        payload: request.body,
        expectedVersion: extractExpectedVersion(request),
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(cancelled.version));
      return sendSuccess(reply, request, cancelled);
    }
  );

  fastify.get(
    '/logistics/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await logService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerLogisticsRoutes };
