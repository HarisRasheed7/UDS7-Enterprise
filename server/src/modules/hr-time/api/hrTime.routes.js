'use strict';

const {
  allocateLeaveBalanceSchema,
  attendanceCaptureItemSchema,
  correctAttendanceSchema,
  createHolidaySchema,
  createLeaveRequestSchema,
  createLeaveTypeSchema,
  createPayrollTimesheetSnapshotSchema,
  createShiftScheduleSchema,
  createShiftSchema,
  decideAttendanceSchema,
  decideLeaveRequestSchema,
  importAttendanceBatchSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const hrTimeService = require('../application/hrTime.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./hrTimeRouteHelpers');

async function registerHrTimeRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // Shifts, Schedules & Holidays
  fastify.get(
    '/hr-time/shifts',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listShifts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-time/shifts',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createShiftSchema })] },
    async (request, reply) => {
      const created = await hrTimeService.createShift({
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

  fastify.get(
    '/hr-time/schedules',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listShiftSchedules({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: { employeeId: request.query?.employeeId || null }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-time/schedules',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createShiftScheduleSchema })]
    },
    async (request, reply) => {
      const created = await hrTimeService.createShiftSchedule({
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
    '/hr-time/holidays',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listHolidays({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-time/holidays',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createHolidaySchema })] },
    async (request, reply) => {
      const created = await hrTimeService.createHoliday({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  // Attendance Capture, Duplicate-Safe Import, Corrections & SoD Approvals
  fastify.get(
    '/hr-time/attendance',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listAttendanceLogs({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: {
          employeeId: request.query?.employeeId || null,
          fromDate: request.query?.fromDate || null,
          toDate: request.query?.toDate || null,
          status: request.query?.status || null
        }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-time/attendance',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: attendanceCaptureItemSchema })
      ]
    },
    async (request, reply) => {
      const created = await hrTimeService.captureAttendance({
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

  fastify.post(
    '/hr-time/attendance/import',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: importAttendanceBatchSchema })
      ]
    },
    async (request, reply) => {
      const result = await hrTimeService.importAttendanceBatch({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: {
          ...request.body,
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.patch(
    '/hr-time/attendance/:id/correct',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: correctAttendanceSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hrTimeService.correctAttendance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        attendanceId: request.params.id,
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
    '/hr-time/attendance/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideAttendanceSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hrTimeService.decideAttendance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        attendanceId: request.params.id,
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

  // Leave Types, Balances & Overlap-Protected Leave Requests
  fastify.get(
    '/hr-time/leave-types',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listLeaveTypes({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-time/leave-types',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createLeaveTypeSchema })] },
    async (request, reply) => {
      const created = await hrTimeService.createLeaveType({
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
    '/hr-time/leave-balances',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listLeaveBalances({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: {
          employeeId: request.query?.employeeId || null,
          leaveYear: request.query?.leaveYear || null
        }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-time/leave-balances',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: allocateLeaveBalanceSchema })
      ]
    },
    async (request, reply) => {
      const saved = await hrTimeService.allocateLeaveBalance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, saved);
    }
  );

  fastify.get(
    '/hr-time/leave-requests',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listLeaveRequests({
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
    '/hr-time/leave-requests',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createLeaveRequestSchema })]
    },
    async (request, reply) => {
      const created = await hrTimeService.createLeaveRequest({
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
    '/hr-time/leave-requests/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideLeaveRequestSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hrTimeService.decideLeaveRequest({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        requestId: request.params.id,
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

  // Payroll Period Snapshots, Audited CSV Export & Audit Events
  fastify.get(
    '/hr-time/payroll-snapshots',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listPayrollSnapshots({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-time/payroll-snapshots',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createPayrollTimesheetSnapshotSchema })
      ]
    },
    async (request, reply) => {
      const created = await hrTimeService.createAndLockPayrollSnapshot({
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
    '/hr-time/reports/export',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const exported = await hrTimeService.exportAttendanceReportCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: {
          employeeId: request.query?.employeeId || null,
          fromDate: request.query?.fromDate || null,
          toDate: request.query?.toDate || null
        },
        context: requestMeta(request)
      });
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return reply.code(200).send(exported.csv);
    }
  );

  fastify.get(
    '/hr-time/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrTimeService.listTimeAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerHrTimeRoutes };
