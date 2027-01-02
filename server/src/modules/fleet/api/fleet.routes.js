'use strict';

const {
  completeFleetAssignmentSchema,
  completeFleetMaintenanceSchema,
  completeFleetTripSchema,
  createFleetAssignmentSchema,
  createFleetComplianceRuleSchema,
  createFleetDriverSchema,
  createFleetFuelExpenseSchema,
  createFleetInspectionIncidentSchema,
  createFleetMaintenanceScheduleSchema,
  createFleetTripSchema,
  createFleetVehicleDocSchema,
  createFleetVehicleSchema,
  decideFleetFuelExpenseSchema,
  resolveFleetInspectionIncidentSchema,
  updateFleetVehicleSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const fleetService = require('../application/fleet.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./fleetRouteHelpers');

async function registerFleetRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/fleet/overview',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const overview = await fleetService.getOverview({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, overview);
    }
  );

  fastify.get(
    '/fleet/compliance-rules',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listComplianceRules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/fleet/compliance-rules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createFleetComplianceRuleSchema })
      ]
    },
    async (request, reply) => {
      const created = await fleetService.createComplianceRule({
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
    '/fleet/vehicles',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listVehicles({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/fleet/vehicles',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createFleetVehicleSchema })]
    },
    async (request, reply) => {
      const created = await fleetService.createVehicle({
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
    '/fleet/vehicles/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const detail = await fleetService.getVehicleById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        vehicleId: request.params.id
      });
      reply.header('etag', formatEtag(detail.version));
      return sendSuccess(reply, request, detail);
    }
  );

  fastify.patch(
    '/fleet/vehicles/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateFleetVehicleSchema })
      ]
    },
    async (request, reply) => {
      const updated = await fleetService.updateVehicle({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        vehicleId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/fleet/vehicles/:id/documents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createFleetVehicleDocSchema })
      ]
    },
    async (request, reply) => {
      const created = await fleetService.addVehicleDocument({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        vehicleId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/fleet/drivers',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listDrivers({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/fleet/drivers',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createFleetDriverSchema })]
    },
    async (request, reply) => {
      const created = await fleetService.createDriver({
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
    '/fleet/assignments',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listAssignments({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/fleet/assignments',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createFleetAssignmentSchema })
      ]
    },
    async (request, reply) => {
      const created = await fleetService.createAssignment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/fleet/assignments/:id/complete',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: completeFleetAssignmentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await fleetService.completeAssignment({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        assignmentId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/fleet/trips',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listTrips({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/fleet/trips',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createFleetTripSchema })]
    },
    async (request, reply) => {
      const created = await fleetService.createTrip({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/fleet/trips/:id/start',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const updated = await fleetService.startTrip({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        tripId: request.params.id,
        payload: { expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/fleet/trips/:id/complete',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: completeFleetTripSchema })
      ]
    },
    async (request, reply) => {
      const updated = await fleetService.completeTrip({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        tripId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/fleet/inspections-incidents',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listInspectionsAndIncidents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/fleet/inspections-incidents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createFleetInspectionIncidentSchema })
      ]
    },
    async (request, reply) => {
      const created = await fleetService.createInspectionOrIncident({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/fleet/inspections-incidents/:id/resolve',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: resolveFleetInspectionIncidentSchema })
      ]
    },
    async (request, reply) => {
      const updated = await fleetService.resolveInspectionOrIncident({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        recordId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/fleet/fuel-expenses',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listFuelAndExpenses({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/fleet/fuel-expenses',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createFleetFuelExpenseSchema })
      ]
    },
    async (request, reply) => {
      const created = await fleetService.createFuelOrExpense({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/fleet/fuel-expenses/:id/decision',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideFleetFuelExpenseSchema })
      ]
    },
    async (request, reply) => {
      const updated = await fleetService.decideFuelOrExpense({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        entryId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        idempotencyKey: extractIdempotencyKey(request),
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/fleet/maintenance-schedules',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listMaintenanceSchedules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/fleet/maintenance-schedules',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createFleetMaintenanceScheduleSchema })
      ]
    },
    async (request, reply) => {
      const created = await fleetService.createMaintenanceSchedule({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/fleet/maintenance-schedules/:id/complete',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: completeFleetMaintenanceSchema })
      ]
    },
    async (request, reply) => {
      const updated = await fleetService.completeMaintenanceSchedule({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        scheduleId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.get(
    '/fleet/utilization-costs',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.getUtilizationAndCostReport({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/fleet/utilization-costs/export.csv',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const csv = await fleetService.exportUtilizationCostsCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', 'attachment; filename="fleet-utilization-costs.csv"');
      return reply.send(csv);
    }
  );

  fastify.get(
    '/fleet/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await fleetService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerFleetRoutes };
