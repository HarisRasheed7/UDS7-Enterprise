'use strict';

const { PERMISSIONS, ERROR_CODES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { ConflictError, NotFoundError, ValidationError } = require('../../../utils/errors');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeTax, emitTaxAudit } = require('./taxSupport');

async function validateTaxCodeRefsInTx(client, orgId, payload) {
  if (payload.jurisdictionId) {
    const j = await repo.findJurisdictionById(client, orgId, payload.jurisdictionId);
    if (!j) throw new NotFoundError(`Tax jurisdiction ${payload.jurisdictionId} not found.`);
  }
  if (payload.taxProfileId) {
    const p = await repo.findTaxProfileById(client, orgId, payload.taxProfileId);
    if (!p) throw new NotFoundError(`Master tax profile ${payload.taxProfileId} not found.`);
  }
  const accountFields = ['outputTaxAccountId', 'inputTaxAccountId', 'withholdingAccountId'];
  for (const field of accountFields) {
    if (payload[field]) {
      const gl = await repo.findGlAccountById(client, orgId, payload[field]);
      if (!gl || gl.status !== 'ACTIVE') {
        throw new NotFoundError(`Active GL account ${payload[field]} (${field}) not found.`);
      }
    }
  }
}

async function listJurisdictions({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listJurisdictions(client, tenantContext.organizationId, filters)
  );
}

async function createJurisdiction({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    try {
      const created = await repo.insertJurisdiction(client, {
        organizationId: tenantContext.organizationId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitTaxAudit(client, tenantContext, {
        action: 'TAX_JURISDICTION_CREATED',
        entityType: 'tax_jurisdiction',
        auditEntityType: 'JURISDICTION',
        entityId: created.id,
        documentNumber: created.jurisdictionCode,
        summary: `Created tax jurisdiction ${created.jurisdictionCode} (${created.name})`,
        newState: created,
        outboxEventType: 'finance.tax.jurisdiction.created',
        outboxPayload: { jurisdictionId: created.id, jurisdictionCode: created.jurisdictionCode },
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Tax jurisdiction code ${payload.jurisdictionCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function updateJurisdiction({
  pool,
  tenantContext,
  tenantCache = null,
  jurisdictionId,
  payload,
  context = {}
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findJurisdictionById(
      client,
      tenantContext.organizationId,
      jurisdictionId
    );
    if (!existing) throw new NotFoundError('Tax jurisdiction not found.');
    assertVersion(existing.version, payload.expectedVersion, 'tax jurisdiction');

    const updated = await repo.updateJurisdiction(
      client,
      tenantContext.organizationId,
      jurisdictionId,
      {
        ...payload,
        actorUserId: tenantContext.userId || null
      }
    );
    await emitTaxAudit(client, tenantContext, {
      action: 'TAX_JURISDICTION_UPDATED',
      entityType: 'tax_jurisdiction',
      auditEntityType: 'JURISDICTION',
      entityId: updated.id,
      documentNumber: updated.jurisdictionCode,
      summary: `Updated tax jurisdiction ${updated.jurisdictionCode}`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function listTaxCodes({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listTaxCodes(client, tenantContext.organizationId, filters)
  );
}

async function getTaxCodeById({ pool, tenantContext, tenantCache = null, taxCodeId }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const tc = await repo.findTaxCodeById(client, tenantContext.organizationId, taxCodeId);
    if (!tc) throw new NotFoundError('Tax code not found.');
    return tc;
  });
}

async function createTaxCode({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    await validateTaxCodeRefsInTx(client, orgId, payload);

    try {
      const created = await repo.insertTaxCode(client, {
        organizationId: orgId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });

      if (payload.initialRate) {
        await repo.insertRateVersion(client, {
          organizationId: orgId,
          taxCodeId: created.id,
          actorUserId: tenantContext.userId || null,
          ...payload.initialRate
        });
      }

      const hydrated = await repo.findTaxCodeById(client, orgId, created.id);
      await emitTaxAudit(client, tenantContext, {
        action: 'TAX_CODE_CREATED',
        entityType: 'tax_code',
        auditEntityType: 'TAX_CODE',
        entityId: hydrated.id,
        documentNumber: hydrated.taxCode,
        summary: `Created tax code ${hydrated.taxCode} (${hydrated.taxCategory})`,
        newState: hydrated,
        outboxEventType: 'finance.tax.code.created',
        outboxPayload: { taxCodeId: hydrated.id, taxCode: hydrated.taxCode },
        context
      });
      return hydrated;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Tax code ${payload.taxCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function updateTaxCode({
  pool,
  tenantContext,
  tenantCache = null,
  taxCodeId,
  payload,
  context = {}
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findTaxCodeById(client, orgId, taxCodeId);
    if (!existing) throw new NotFoundError('Tax code not found.');
    assertVersion(existing.version, payload.expectedVersion, 'tax code');

    await validateTaxCodeRefsInTx(client, orgId, payload);

    const updated = await repo.updateTaxCode(client, orgId, taxCodeId, {
      ...payload,
      actorUserId: tenantContext.userId || null
    });
    await emitTaxAudit(client, tenantContext, {
      action: 'TAX_CODE_UPDATED',
      entityType: 'tax_code',
      auditEntityType: 'TAX_CODE',
      entityId: updated.id,
      documentNumber: updated.taxCode,
      summary: `Updated tax code ${updated.taxCode}`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function addTaxRateVersion({
  pool,
  tenantContext,
  tenantCache = null,
  taxCodeId,
  payload,
  context = {}
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existingCode = await repo.findTaxCodeById(client, orgId, taxCodeId);
    if (!existingCode) throw new NotFoundError('Tax code not found.');

    const createdRate = await repo.insertRateVersion(client, {
      organizationId: orgId,
      taxCodeId,
      actorUserId: tenantContext.userId || null,
      ...payload
    });

    await emitTaxAudit(client, tenantContext, {
      action: 'TAX_RATE_VERSION_ADDED',
      entityType: 'tax_rate_version',
      auditEntityType: 'TAX_RATE',
      entityId: createdRate.id,
      documentNumber: `${existingCode.taxCode}-v${createdRate.versionNumber}`,
      summary: `Added rate version v${createdRate.versionNumber} (${createdRate.ratePercent}%) effective ${createdRate.effectiveFrom} for ${existingCode.taxCode}`,
      newState: createdRate,
      outboxEventType: 'finance.tax.rate.versioned',
      outboxPayload: {
        taxCodeId,
        taxCode: existingCode.taxCode,
        rateVersionId: createdRate.id,
        versionNumber: createdRate.versionNumber,
        ratePercent: createdRate.ratePercent,
        effectiveFrom: createdRate.effectiveFrom
      },
      context
    });

    return repo.findTaxCodeById(client, orgId, taxCodeId);
  });
}

async function validateTaxGroupItemsInTx(client, orgId, items) {
  const seenCodes = new Set();
  const seenSeq = new Set();
  for (const item of items || []) {
    if (seenCodes.has(item.taxCodeId)) {
      throw new ValidationError('Duplicate taxCodeId inside tax group items.');
    }
    if (seenSeq.has(item.sequenceNo)) {
      throw new ValidationError(`Duplicate sequenceNo ${item.sequenceNo} inside tax group items.`);
    }
    seenCodes.add(item.taxCodeId);
    seenSeq.add(item.sequenceNo);
    const tc = await repo.findTaxCodeById(client, orgId, item.taxCodeId);
    if (!tc) throw new NotFoundError(`Tax code ${item.taxCodeId} not found.`);
  }
}

async function listTaxGroups({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listTaxGroups(client, tenantContext.organizationId, filters)
  );
}

async function createTaxGroup({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    await validateTaxGroupItemsInTx(client, orgId, payload.items);

    try {
      const created = await repo.insertTaxGroup(client, {
        organizationId: orgId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitTaxAudit(client, tenantContext, {
        action: 'TAX_GROUP_CREATED',
        entityType: 'tax_group',
        auditEntityType: 'TAX_GROUP',
        entityId: created.id,
        documentNumber: created.groupCode,
        summary: `Created tax group ${created.groupCode} with ${created.items.length} component(s)`,
        newState: created,
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Tax group code ${payload.groupCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function updateTaxGroup({
  pool,
  tenantContext,
  tenantCache = null,
  groupId,
  payload,
  context = {}
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findTaxGroupById(client, orgId, groupId);
    if (!existing) throw new NotFoundError('Tax group not found.');
    assertVersion(existing.version, payload.expectedVersion, 'tax group');

    if (Array.isArray(payload.items)) {
      await validateTaxGroupItemsInTx(client, orgId, payload.items);
    }

    const updated = await repo.updateTaxGroup(client, orgId, groupId, {
      ...payload,
      actorUserId: tenantContext.userId || null
    });
    await emitTaxAudit(client, tenantContext, {
      action: 'TAX_GROUP_UPDATED',
      entityType: 'tax_group',
      auditEntityType: 'TAX_GROUP',
      entityId: updated.id,
      documentNumber: updated.groupCode,
      summary: `Updated tax group ${updated.groupCode}`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

module.exports = {
  listJurisdictions,
  createJurisdiction,
  updateJurisdiction,
  listTaxCodes,
  getTaxCodeById,
  createTaxCode,
  updateTaxCode,
  addTaxRateVersion,
  listTaxGroups,
  createTaxGroup,
  updateTaxGroup
};
