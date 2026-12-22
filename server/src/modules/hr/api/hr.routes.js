'use strict';

const {
  addEmployeeEmergencyContactSchema,
  archiveRestoreEmployeeSchema,
  assignEmployeeSkillSchema,
  attachEmployeeDocumentSchema,
  createEmployeeContractSchema,
  createEmployeeSchema,
  createHrPositionSchema,
  createHrSkillSchema,
  createLifecycleEventSchema,
  decideLifecycleEventSchema,
  updateEmployeeSchema,
  updateHrPositionSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const hrService = require('../application/hr.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./hrRouteHelpers');

async function registerHrRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // Departments & Positions & Skills
  fastify.get(
    '/hr/departments',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrService.listDepartments({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/hr/positions',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrService.listPositions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: { status: request.query?.status || null }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr/positions',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createHrPositionSchema })]
    },
    async (request, reply) => {
      const created = await hrService.createPosition({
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
    '/hr/positions/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateHrPositionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hrService.updatePosition({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        positionId: request.params.id,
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

  fastify.get(
    '/hr/skills',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrService.listSkills({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr/skills',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createHrSkillSchema })]
    },
    async (request, reply) => {
      const created = await hrService.createSkill({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  // Employee Directory & Profiles (Field-Level Privacy Masked)
  fastify.get(
    '/hr/employees',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrService.listEmployees({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: {
          departmentId: request.query?.departmentId || null,
          employmentStatus: request.query?.employmentStatus || null,
          includeArchived: request.query?.includeArchived === 'true',
          search: request.query?.search || null
        }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/hr/employees/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const emp = await hrService.getEmployeeById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.params.id
      });
      reply.header('ETag', formatEtag(emp.version));
      return sendSuccess(reply, request, emp);
    }
  );

  fastify.post(
    '/hr/employees',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createEmployeeSchema })]
    },
    async (request, reply) => {
      const created = await hrService.createEmployee({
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
    '/hr/employees/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateEmployeeSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hrService.updateEmployee({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.params.id,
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
    '/hr/employees/:id/archive-restore',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: archiveRestoreEmployeeSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hrService.archiveOrRestoreEmployee({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.params.id,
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

  // Employee Emergency Contacts, Skills, Documents & Compensation Contracts
  fastify.post(
    '/hr/employees/:id/emergency-contacts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: addEmployeeEmergencyContactSchema })
      ]
    },
    async (request, reply) => {
      const created = await hrService.addEmergencyContact({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  fastify.post(
    '/hr/employees/:id/skills',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: assignEmployeeSkillSchema })
      ]
    },
    async (request, reply) => {
      const saved = await hrService.assignEmployeeSkill({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, saved);
    }
  );

  fastify.post(
    '/hr/employees/:id/documents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: attachEmployeeDocumentSchema })
      ]
    },
    async (request, reply) => {
      const attached = await hrService.attachEmployeeDocument({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, attached);
    }
  );

  fastify.get(
    '/hr/contracts',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrService.listEmployeeContracts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.query?.employeeId || null
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr/employees/:id/contracts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createEmployeeContractSchema })
      ]
    },
    async (request, reply) => {
      const created = await hrService.createEmployeeContract({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  // Governed Lifecycle Events & SoD Approval
  fastify.get(
    '/hr/lifecycle-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrService.listLifecycleEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: {
          employeeId: request.query?.employeeId || null,
          status: request.query?.status || null
        }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr/employees/:id/lifecycle-events',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createLifecycleEventSchema })
      ]
    },
    async (request, reply) => {
      const created = await hrService.createLifecycleEvent({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        employeeId: request.params.id,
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
    '/hr/lifecycle-events/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideLifecycleEventSchema })
      ]
    },
    async (request, reply) => {
      const decided = await hrService.decideLifecycleEvent({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        eventId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(decided.version));
      return sendSuccess(reply, request, decided);
    }
  );

  // HR Reports, Audited CSV Export & Audit Events
  fastify.get(
    '/hr/reports/summary',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const report = await hrService.getHrSummaryReport({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, report);
    }
  );

  fastify.get(
    '/hr/reports/export',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const exported = await hrService.exportHrDirectoryCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: {
          departmentId: request.query?.departmentId || null,
          employmentStatus: request.query?.employmentStatus || null
        },
        context: requestMeta(request)
      });
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return reply.code(200).send(exported.csv);
    }
  );

  fastify.get(
    '/hr/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrService.listHrAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerHrRoutes };
