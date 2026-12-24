'use strict';

const {
  createEmployeeLoanSchema,
  createPayPeriodSchema,
  createPayrollComponentSchema,
  createPayrollRunSchema,
  createSalaryStructureSchema,
  decidePayrollRunSchema,
  postOrPayPayrollRunSchema,
  recalculatePayrollRunSchema,
  reversePayrollRunSchema,
  upsertPayrollControlSettingsSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const hrPayrollService = require('../application/hrPayroll.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./hrPayrollRouteHelpers');

async function registerHrPayrollRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // Control Settings, Components, Structures, Loans & Pay Periods
  fastify.get(
    '/hr-payroll/control-settings',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const data = await hrPayrollService.getControlSettings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.put(
    '/hr-payroll/control-settings',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: upsertPayrollControlSettingsSchema })
      ]
    },
    async (request, reply) => {
      const saved = await hrPayrollService.upsertControlSettings({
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
    '/hr-payroll/components',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrPayrollService.listComponents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-payroll/components',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createPayrollComponentSchema })
      ]
    },
    async (request, reply) => {
      const created = await hrPayrollService.createComponent({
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
    '/hr-payroll/structures',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrPayrollService.listStructures({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-payroll/structures',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createSalaryStructureSchema })
      ]
    },
    async (request, reply) => {
      const created = await hrPayrollService.createStructure({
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
    '/hr-payroll/loans',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrPayrollService.listEmployeeLoans({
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
    '/hr-payroll/loans',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createEmployeeLoanSchema })]
    },
    async (request, reply) => {
      const created = await hrPayrollService.createEmployeeLoan({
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
    '/hr-payroll/pay-periods',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrPayrollService.listPayPeriods({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/hr-payroll/pay-periods',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createPayPeriodSchema })]
    },
    async (request, reply) => {
      const created = await hrPayrollService.createPayPeriod({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, created);
    }
  );

  // Payroll Calculation Runs, Reruns, SoD Approvals, GL Post, Pay, Reverse & Exports
  fastify.get(
    '/hr-payroll/runs',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrPayrollService.listPayrollRuns({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: { status: request.query?.status || null }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/hr-payroll/runs/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const run = await hrPayrollService.getPayrollRunById({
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
    '/hr-payroll/runs',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createPayrollRunSchema })]
    },
    async (request, reply) => {
      const created = await hrPayrollService.createAndCalculatePayrollRun({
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
    '/hr-payroll/runs/:id/recalculate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: recalculatePayrollRunSchema })
      ]
    },
    async (request, reply) => {
      const updated = await hrPayrollService.recalculatePayrollRun({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id,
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
    '/hr-payroll/runs/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decidePayrollRunSchema })
      ]
    },
    async (request, reply) => {
      const decided = await hrPayrollService.decidePayrollRun({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id,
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

  fastify.post(
    '/hr-payroll/runs/:id/post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: postOrPayPayrollRunSchema })
      ]
    },
    async (request, reply) => {
      const posted = await hrPayrollService.postPayrollRunToGl({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id,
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
    '/hr-payroll/runs/:id/pay',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: postOrPayPayrollRunSchema })
      ]
    },
    async (request, reply) => {
      const paid = await hrPayrollService.payPayrollRun({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(paid.version));
      return sendSuccess(reply, request, paid);
    }
  );

  fastify.post(
    '/hr-payroll/runs/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reversePayrollRunSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await hrPayrollService.reversePayrollRun({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id,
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

  fastify.get(
    '/hr-payroll/runs/:id/export',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const exported = await hrPayrollService.exportPayrollBankRegisterCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        runId: request.params.id,
        context: requestMeta(request)
      });
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return reply.code(200).send(exported.csv);
    }
  );

  fastify.get(
    '/hr-payroll/payslips/:id/pdf',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const pdf = await hrPayrollService.generatePayslipPdf({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payslipId: request.params.id,
        context: requestMeta(request)
      });
      reply.header('Content-Type', pdf.mimeType);
      reply.header('Content-Disposition', `attachment; filename="${pdf.filename}"`);
      return reply.code(200).send(pdf.buffer);
    }
  );

  fastify.get(
    '/hr-payroll/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await hrPayrollService.listPayrollAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerHrPayrollRoutes };
