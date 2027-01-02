'use strict';

const crypto = require('crypto');
const { AUDIT_OUTCOMES } = require('@platform/shared');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { ConflictError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');

function stableStringify(value) {
  if (value === null || value === undefined) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashPayload(payload) {
  const copy = { ...(payload || {}) };
  delete copy.idempotencyKey;
  return crypto.createHash('sha256').update(stableStringify(copy)).digest('hex');
}

async function authorizeFleet({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode,
  companyId = null,
  branchId = null
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || tenantContext.companyId || undefined,
      branchId: branchId || tenantContext.branchId || undefined
    },
    tenantCache
  });
}

async function hasFleetPermission({ pool, tenantContext, tenantCache = null, permissionCode }) {
  try {
    await authorizeFleet({ pool, tenantContext, tenantCache, permissionCode });
    return true;
  } catch (err) {
    if (err && (err.statusCode === 403 || err.name === 'ForbiddenError')) {
      return false;
    }
    throw err;
  }
}

function assertVersion(currentVersion, expectedVersion, entityName = 'fleet record') {
  domain.assertVersionMatch(currentVersion, expectedVersion, entityName);
}

async function emitFleetAudit(
  client,
  tenantContext,
  {
    action,
    entityType,
    auditEntityType,
    entityId,
    documentNumber = null,
    summary,
    metadata = {},
    outboxEventType = null,
    outboxPayload = {},
    context = {}
  }
) {
  await repo.insertAuditEvent(client, {
    organizationId: tenantContext.organizationId,
    entityType: auditEntityType || 'VEHICLE',
    entityId,
    documentNumber,
    eventType: action,
    actorUserId: tenantContext.userId || null,
    summary,
    metadata
  });

  await recordAuditEvent(client, tenantContext, {
    action,
    entityType,
    entityId,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'fleet',
    summary,
    metadata,
    ipAddress: context.ip || null
  });

  if (outboxEventType) {
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: outboxEventType,
      aggregateType: entityType,
      aggregateId: entityId,
      payload: outboxPayload
    });
  }
}

async function runWithFleetIdempotency(
  client,
  tenantContext,
  { operationScope, idempotencyKey, requestPayload, responseStatus = 200, execute }
) {
  const cleanKey = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (!cleanKey) {
    return { replayed: false, data: await execute() };
  }
  const orgId = tenantContext.organizationId;
  const reqHash = hashPayload(requestPayload);
  const existing = await repo.findIdempotencyRecord(client, orgId, operationScope, cleanKey);
  if (existing) {
    if (existing.request_hash !== reqHash) {
      throw new ConflictError(
        `Idempotency-Key "${cleanKey}" already used for "${operationScope}" with a different payload.`
      );
    }
    return { replayed: true, data: existing.response_body };
  }

  const data = await execute();
  await repo.insertIdempotencyRecord(client, {
    organizationId: orgId,
    operationScope,
    idempotencyKey: cleanKey,
    requestHash: reqHash,
    responseStatus,
    responseBody: data
  });
  return { replayed: false, data };
}

module.exports = {
  authorizeFleet,
  hasFleetPermission,
  assertVersion,
  emitFleetAudit,
  runWithFleetIdempotency
};
