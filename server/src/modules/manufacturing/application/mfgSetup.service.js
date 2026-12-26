'use strict';

const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeMfg, emitMfgAudit } = require('./mfgSupport');

async function assertGlAccountActive(client, orgId, accountId, label) {
  if (!accountId) return null;
  const acc = await repo.findGlAccountById(client, orgId, accountId);
  if (!acc || acc.status !== 'ACTIVE') {
    throw new NotFoundError(`${label} GL account ${accountId} was not found or inactive.`);
  }
  return acc;
}

async function getControlSettings({ pool, tenantContext, tenantCache = null }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MANUFACTURING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.getControlSettings(client, tenantContext.organizationId)
  );
}

async function upsertControlSettings({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.getControlSettings(client, orgId);
    if (existing) {
      assertVersion(existing.version, payload.expectedVersion, 'manufacturing control settings');
    }

    await assertGlAccountActive(client, orgId, payload.rawMaterialAccountId, 'Raw Material');
    await assertGlAccountActive(client, orgId, payload.wipAccountId, 'WIP');
    await assertGlAccountActive(client, orgId, payload.finishedGoodsAccountId, 'Finished Goods');
    await assertGlAccountActive(
      client,
      orgId,
      payload.overheadAbsorptionAccountId,
      'Overhead Absorption'
    );
    await assertGlAccountActive(client, orgId, payload.scrapVarianceAccountId, 'Scrap Variance');

    const saved = await repo.upsertControlSettings(
      client,
      orgId,
      payload,
      tenantContext.userId || null
    );

    await emitMfgAudit(client, tenantContext, {
      action: 'MFG_CONTROL_SETTINGS_SAVED',
      entityType: 'mfg_control_setting',
      auditEntityType: 'CONTROL',
      entityId: saved.id,
      summary: `Updated Manufacturing GL control settings (${saved.defaultCurrency})`,
      context
    });

    return saved;
  });
}

async function listWorkCenters({ pool, tenantContext, tenantCache = null }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MANUFACTURING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listWorkCenters(client, tenantContext.organizationId)
  );
}

async function createWorkCenter({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_CONFIG_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.warehouseId) {
      const wh = await repo.findWarehouseById(client, orgId, payload.warehouseId);
      if (!wh) throw new NotFoundError('Warehouse not found.');
    }
    if (payload.locationId) {
      const loc = await repo.findLocationById(client, orgId, payload.locationId);
      if (!loc) throw new NotFoundError('Location not found.');
    }

    const created = await repo.createWorkCenter(
      client,
      orgId,
      payload,
      tenantContext.userId || null
    );

    await emitMfgAudit(client, tenantContext, {
      action: 'MFG_WORK_CENTER_CREATED',
      entityType: 'mfg_work_center',
      auditEntityType: 'WORK_CENTER',
      entityId: created.id,
      documentNumber: created.workCenterCode,
      summary: `Created work center ${created.workCenterCode} (${created.name})`,
      outboxEventType: 'mfg.work_center.created',
      outboxPayload: { workCenterId: created.id, workCenterCode: created.workCenterCode },
      context
    });

    return created;
  });
}

async function listRoutings({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MANUFACTURING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listRoutings(client, tenantContext.organizationId, filters)
  );
}

async function createRouting({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const product = await repo.findProductById(client, orgId, payload.productId);
    if (!product) throw new NotFoundError('Finished product not found.');

    const uomId = payload.uomId || product.default_uom_id;
    const uom = await repo.findUomById(client, orgId, uomId);
    if (!uom) throw new NotFoundError('Unit of measure not found.');

    for (const op of payload.operations) {
      const wc = await repo.findWorkCenterById(client, orgId, op.workCenterId);
      if (!wc) throw new NotFoundError(`Work center ${op.workCenterId} not found.`);
      if (wc.status !== 'ACTIVE') {
        throw new BusinessRuleError(`Work center "${wc.workCenterCode}" is ${wc.status}.`);
      }
    }

    const created = await repo.createRouting(
      client,
      orgId,
      { ...payload, uomId },
      tenantContext.userId || null
    );

    await emitMfgAudit(client, tenantContext, {
      action: 'MFG_ROUTING_CREATED',
      entityType: 'mfg_routing',
      auditEntityType: 'ROUTING',
      entityId: created.id,
      documentNumber: created.routingCode,
      summary: `Created routing ${created.routingCode} for product ${product.sku}`,
      outboxEventType: 'mfg.routing.created',
      outboxPayload: { routingId: created.id, routingCode: created.routingCode },
      context
    });

    return created;
  });
}

module.exports = {
  getControlSettings,
  upsertControlSettings,
  listWorkCenters,
  createWorkCenter,
  listRoutings,
  createRouting
};
