'use strict';

const crypto = require('crypto');
const { AUDIT_OUTCOMES, ERROR_CODES, PERMISSIONS } = require('@platform/shared');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { ConflictError } = require('../../../utils/errors');
const repo = require('../infrastructure/repositories');

function hashRequestPayload(payload) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload || {}))
    .digest('hex');
}

function assertVersion(currentVersion, expectedVersion, label) {
  if (expectedVersion !== undefined && expectedVersion !== null) {
    if (Number(currentVersion) !== Number(expectedVersion)) {
      throw new ConflictError(
        `The ${label} was modified concurrently. Refresh and retry.`,
        ERROR_CODES.STALE_VERSION,
        [{ currentVersion: Number(currentVersion), expectedVersion: Number(expectedVersion) }]
      );
    }
  }
}

async function authorizeHr({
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

async function hasHrPermission({ pool, tenantContext, tenantCache = null, permissionCode }) {
  try {
    await authorizeHr({ pool, tenantContext, tenantCache, permissionCode });
    return true;
  } catch (err) {
    if (err && err.statusCode === 403) {
      return false;
    }
    throw err;
  }
}

async function resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache = null }) {
  const canViewPersonal = await hasHrPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_PERSONAL_VIEW
  });
  const canViewBank = await hasHrPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BANK_VIEW
  });
  const canViewCompensation = await hasHrPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_COMPENSATION_VIEW
  });
  const canViewDocuments = await hasHrPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_DOCUMENT_VIEW
  });

  return {
    canViewPersonal,
    canViewBank,
    canViewCompensation,
    canViewDocuments
  };
}

async function emitHrAudit(
  client,
  tenantContext,
  {
    action,
    entityType,
    auditEntityType,
    entityId,
    documentNumber = null,
    summary,
    previousState = null,
    newState = null,
    outboxEventType = null,
    outboxPayload = {},
    context = {}
  }
) {
  await recordAuditEvent(client, tenantContext, {
    action,
    entityType,
    entityId,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'hr',
    summary,
    previousState,
    newState,
    correlationId: context.correlationId || null,
    ipAddress: context.ip || null
  });

  if (auditEntityType) {
    await repo.insertHrAuditEvent(client, {
      organizationId: tenantContext.organizationId,
      entityType: auditEntityType,
      entityId,
      documentNumber,
      eventType: action,
      actorUserId: tenantContext.userId || null,
      summary,
      metadata: outboxPayload || {}
    });
  }

  if (outboxEventType) {
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: outboxEventType,
      aggregateType: entityType,
      aggregateId: entityId,
      payload: {
        ...outboxPayload,
        correlationId: context.correlationId || null
      }
    });
  }
}

async function runWithHrIdempotency(
  client,
  tenantContext,
  { operationScope, idempotencyKey, requestPayload, responseStatus = 200, execute }
) {
  const orgId = tenantContext.organizationId;
  const reqHash = hashRequestPayload(requestPayload);

  if (idempotencyKey) {
    const existing = await repo.findIdempotencyRecord(
      client,
      orgId,
      operationScope,
      idempotencyKey
    );
    if (existing) {
      if (existing.request_hash !== reqHash) {
        throw new ConflictError(
          `Idempotency key "${idempotencyKey}" already used with a different ${operationScope} payload.`,
          ERROR_CODES.CONFLICT
        );
      }
      return { replayed: true, data: existing.response_body };
    }
  }

  const data = await execute();

  if (idempotencyKey) {
    await repo.insertIdempotencyRecord(client, {
      organizationId: orgId,
      operationScope,
      idempotencyKey,
      requestHash: reqHash,
      responseStatus,
      responseBody: data
    });
  }

  return { replayed: false, data };
}

module.exports = {
  hashRequestPayload,
  assertVersion,
  authorizeHr,
  hasHrPermission,
  resolveEmployeeViewCapabilities,
  emitHrAudit,
  runWithHrIdempotency
};
