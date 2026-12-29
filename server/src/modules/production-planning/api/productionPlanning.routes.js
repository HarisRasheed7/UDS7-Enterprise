'use strict';

const {
  createDemandPlanSchema,
  createProductionScheduleSchema,
  decideProductionScheduleSchema,
  releasePlannedOrderSchema,
  reschedulePlannedOrderSchema,
  upsertCapacityCalendarSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const ppService = require('../application/pp.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./ppRouteHelpers');

async function registerProductionPlanningRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/planning/capacity-calendars',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await ppService.listCapacityCalendars({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.put(
    '/planning/capacity-calendars',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: upsertCapacityCalendarSchema })
      ]
    },
    async (request, reply) => {
      const saved = await ppService.upsertCapacityCalendar({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, saved);
    }
  );

  fastify.get(
    '/planning/demand-plans',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await ppService.listDemandPlans({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/planning/demand-plans',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createDemandPlanSchema })] },
    async (request, reply) => {
      const created = await ppService.createDemandPlan({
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
    '/planning/schedules',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await ppService.listProductionSchedules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/planning/schedules/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const sch = await ppService.getProductionScheduleById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        scheduleId: request.params.id
      });
      reply.header('ETag', formatEtag(sch.version));
      return sendSuccess(reply, request, sch);
    }
  );

  fastify.post(
    '/planning/schedules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createProductionScheduleSchema })
      ]
    },
    async (request, reply) => {
      const created = await ppService.createProductionSchedule({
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
    '/planning/schedules/:id/submit',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const submitted = await ppService.submitProductionSchedule({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        scheduleId: request.params.id,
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
    '/planning/schedules/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideProductionScheduleSchema })
      ]
    },
    async (request, reply) => {
      const decided = await ppService.decideProductionSchedule({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        scheduleId: request.params.id,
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
    '/planning/schedules/:id/replan',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const replanned = await ppService.replanProductionSchedule({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        scheduleId: request.params.id,
        payload: {
          ...(request.body || {}),
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(replanned.version));
      return sendSuccess(reply, request, replanned);
    }
  );

  fastify.post(
    '/planning/planned-orders/:id/reschedule',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reschedulePlannedOrderSchema })
      ]
    },
    async (request, reply) => {
      const updated = await ppService.reschedulePlannedOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        plannedOrderId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/planning/planned-orders/:id/release',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: releasePlannedOrderSchema })
      ]
    },
    async (request, reply) => {
      const released = await ppService.releasePlannedOrder({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        plannedOrderId: request.params.id,
        payload: {
          ...(request.body || {}),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, released);
    }
  );

  fastify.get(
    '/planning/schedules/:id/export',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const { filename, csv } = await ppService.exportScheduleCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        scheduleId: request.params.id,
        context: requestMeta(request)
      });
      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .code(200)
        .send(csv);
    }
  );

  fastify.get(
    '/planning/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const events = await ppService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, events);
    }
  );
}

module.exports = { registerProductionPlanningRoutes };
