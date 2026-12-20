'use strict';

const {
  calculateTaxRequestSchema,
  createTaxCodeSchema,
  createTaxExemptionSchema,
  createTaxGroupSchema,
  createTaxJurisdictionSchema,
  createTaxRateVersionSchema,
  decideTaxExemptionSchema,
  postTaxTransactionSchema,
  reverseTaxTransactionSchema,
  taxSummaryReportQuerySchema,
  updateTaxCodeSchema,
  updateTaxGroupSchema,
  updateTaxJurisdictionSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const taxService = require('../application/tax.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./taxRouteHelpers');

async function registerTaxRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  // Jurisdictions
  fastify.get(
    '/tax/jurisdictions',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const activeOnly = request.query?.activeOnly === 'true';
      const rows = await taxService.listJurisdictions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: { activeOnly }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/tax/jurisdictions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createTaxJurisdictionSchema })
      ]
    },
    async (request, reply) => {
      const created = await taxService.createJurisdiction({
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
    '/tax/jurisdictions/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateTaxJurisdictionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await taxService.updateJurisdiction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        jurisdictionId: request.params.id,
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

  // Tax Codes & Effective-Dated Rate Versions
  fastify.get(
    '/tax/codes',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const activeOnly = request.query?.activeOnly === 'true';
      const scopeType = request.query?.scopeType || null;
      const rows = await taxService.listTaxCodes({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: { activeOnly, scopeType }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/tax/codes/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const row = await taxService.getTaxCodeById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        taxCodeId: request.params.id
      });
      reply.header('ETag', formatEtag(row.version));
      return sendSuccess(reply, request, row);
    }
  );

  fastify.post(
    '/tax/codes',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createTaxCodeSchema })]
    },
    async (request, reply) => {
      const created = await taxService.createTaxCode({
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
    '/tax/codes/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateTaxCodeSchema })
      ]
    },
    async (request, reply) => {
      const updated = await taxService.updateTaxCode({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        taxCodeId: request.params.id,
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
    '/tax/codes/:id/rates',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createTaxRateVersionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await taxService.addTaxRateVersion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        taxCodeId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendCreated(reply, request, updated);
    }
  );

  // Tax Groups
  fastify.get(
    '/tax/groups',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const activeOnly = request.query?.activeOnly === 'true';
      const rows = await taxService.listTaxGroups({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: { activeOnly }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/tax/groups',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createTaxGroupSchema })]
    },
    async (request, reply) => {
      const created = await taxService.createTaxGroup({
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
    '/tax/groups/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateTaxGroupSchema })
      ]
    },
    async (request, reply) => {
      const updated = await taxService.updateTaxGroup({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        groupId: request.params.id,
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

  // Exemptions
  fastify.get(
    '/tax/exemptions',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await taxService.listExemptions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: {
          status: request.query?.status || null,
          partyType: request.query?.partyType || null
        }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.post(
    '/tax/exemptions',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createTaxExemptionSchema })]
    },
    async (request, reply) => {
      const created = await taxService.createExemption({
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
    '/tax/exemptions/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideTaxExemptionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await taxService.decideExemption({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        exemptionId: request.params.id,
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

  // Deterministic Tax Calculation Preview / Transaction Persistence
  fastify.post(
    '/tax/calculate',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: calculateTaxRequestSchema })]
    },
    async (request, reply) => {
      const payload = {
        ...request.body,
        idempotencyKey: extractIdempotencyKey(request)
      };
      const result = await taxService.calculateTax({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload,
        context: requestMeta(request)
      });
      if (result.persisted) {
        return sendCreated(reply, request, result);
      }
      return sendSuccess(reply, request, result);
    }
  );

  // Immutable Posted Tax Transactions & GL Lifecycle
  fastify.get(
    '/tax/transactions',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await taxService.listTaxTransactions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: {
          fromDate: request.query?.fromDate || null,
          toDate: request.query?.toDate || null,
          jurisdictionId: request.query?.jurisdictionId || null,
          direction: request.query?.direction || null,
          status: request.query?.status || null,
          includeLines: request.query?.includeLines === 'true'
        }
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/tax/transactions/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const tx = await taxService.getTaxTransactionById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        taxTransactionId: request.params.id
      });
      reply.header('ETag', formatEtag(tx.version));
      return sendSuccess(reply, request, tx);
    }
  );

  fastify.post(
    '/tax/transactions/:id/post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: postTaxTransactionSchema })
      ]
    },
    async (request, reply) => {
      const posted = await taxService.postTaxTransaction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        taxTransactionId: request.params.id,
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
    '/tax/transactions/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseTaxTransactionSchema })
      ]
    },
    async (request, reply) => {
      const reversed = await taxService.reverseTaxTransaction({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        taxTransactionId: request.params.id,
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

  // Tax Liability Reporting, Export & Audit Events
  fastify.get(
    '/tax/reports/summary',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: taxSummaryReportQuerySchema })
      ]
    },
    async (request, reply) => {
      const report = await taxService.getTaxSummaryReport({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, report);
    }
  );

  fastify.get(
    '/tax/reports/export',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: taxSummaryReportQuerySchema })
      ]
    },
    async (request, reply) => {
      const exported = await taxService.exportTaxReportCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query,
        context: requestMeta(request)
      });
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return reply.code(200).send(exported.csv);
    }
  );

  fastify.get(
    '/tax/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await taxService.listTaxAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, rows);
    }
  );
}

module.exports = { registerTaxRoutes };
