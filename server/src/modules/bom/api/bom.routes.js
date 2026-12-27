'use strict';

const {
  createBomHeaderSchema,
  createBomRevisionSchema,
  decideBomRevisionSchema,
  explodeBomSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const bomService = require('../application/bom.service');
const {
  ensurePool,
  extractExpectedVersion,
  extractIdempotencyKey,
  formatEtag,
  requestMeta
} = require('./bomRouteHelpers');

async function registerBomRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/bom/headers',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const rows = await bomService.listBomHeaders({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, rows);
    }
  );

  fastify.get(
    '/bom/headers/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const header = await bomService.getBomHeaderById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        headerId: request.params.id
      });
      reply.header('ETag', formatEtag(header.version));
      return sendSuccess(reply, request, header);
    }
  );

  fastify.post(
    '/bom/headers',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: createBomHeaderSchema })] },
    async (request, reply) => {
      const created = await bomService.createBomHeader({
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
    '/bom/headers/:id/revisions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: createBomRevisionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await bomService.createBomRevision({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        headerId: request.params.id,
        payload: {
          ...request.body,
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      return sendCreated(reply, request, updated);
    }
  );

  fastify.post(
    '/bom/revisions/:id/submit',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const submitted = await bomService.submitBomRevision({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        revisionId: request.params.id,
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
    '/bom/revisions/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: decideBomRevisionSchema })
      ]
    },
    async (request, reply) => {
      const decided = await bomService.decideBomRevision({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        revisionId: request.params.id,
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
    '/bom/revisions/:id/explode',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: explodeBomSchema })
      ]
    },
    async (request, reply) => {
      const result = await bomService.explodeBomRevision({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        revisionId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.get(
    '/bom/revisions/:id/export',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const { filename, csv } = await bomService.exportBomRevisionCsv({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        revisionId: request.params.id,
        query: request.query || {},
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
    '/bom/audit-events',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const events = await bomService.listAuditEvents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        filters: request.query || {}
      });
      return sendSuccess(reply, request, events);
    }
  );
}

module.exports = { registerBomRoutes };
