'use strict';

const { AUDIT_OUTCOMES, PERMISSIONS, toDecimal, formatQuantity } = require('@platform/shared');
const PG_UNIQUE_VIOLATION = '23505';
const { withTenantTransaction, executeWithDeadlockRetry } = require('../../../database');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { parsePaginationQuery } = require('../../../utils/query');
const {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError
} = require('../../../utils/errors');
const { inventoryService, inventoryDomain } = require('../../inventory');
const domain = require('../domain/engine');
const repo = require('../infrastructure/repositories/warehouse.repository');

function buildPaginationMeta(pagination, totalItems) {
  return {
    page: pagination.page,
    pageSize: pagination.pageSize,
    totalItems,
    totalPages: Math.max(1, Math.ceil(totalItems / pagination.pageSize))
  };
}

async function emitWarehouseAuditAndOutbox(
  client,
  tenantContext,
  {
    action,
    entityType,
    entityId,
    summary,
    previousState = null,
    newState = null,
    metadata = {},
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
    module: 'warehouse',
    summary,
    previousState,
    newState,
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

async function assertWarehousePermitted({
  pool,
  client = null,
  tenantContext,
  tenantCache = null,
  warehouse,
  permissionCode,
  capability = null
}) {
  if (permissionCode) {
    await assertAuthorized({
      pool,
      tenantContext,
      permissionCode,
      scope: {
        companyId: warehouse.company_id || tenantContext.companyId || undefined,
        branchId: warehouse.branch_id || tenantContext.branchId || undefined,
        warehouseId: warehouse.id,
        locationId: warehouse.location_id || undefined
      },
      tenantCache
    });
  }

  if (client && capability) {
    const grant = await repo.findAccessGrant(
      client,
      tenantContext.organizationId,
      warehouse.id,
      tenantContext.userId
    );
    domain.assertWarehouseOperatorAccess(warehouse, grant, capability);
  }
}

async function assertWarehouseExistsAndAuthorized({
  pool,
  client,
  tenantContext,
  tenantCache = null,
  warehouseId,
  permissionCode,
  capability = null,
  requireActiveStatus = false
}) {
  const warehouse = await repo.findWarehouseById(client, tenantContext.organizationId, warehouseId);
  if (!warehouse) {
    throw new NotFoundError('Warehouse was not found.');
  }
  if (requireActiveStatus && warehouse.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Warehouse "${warehouse.code}" is ${warehouse.status} and cannot process movements.`
    );
  }
  await assertWarehousePermitted({
    pool,
    client,
    tenantContext,
    tenantCache,
    warehouse,
    permissionCode,
    capability
  });
  return warehouse;
}

async function createWarehouse({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_MANAGE,
    scope: {
      companyId: payload.companyId || tenantContext.companyId || undefined,
      branchId: payload.branchId || tenantContext.branchId || undefined
    },
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const dupCode = await repo.findWarehouseByCode(client, orgId, payload.code);
    if (dupCode) {
      throw new ConflictError(`Warehouse code "${payload.code}" already exists.`);
    }

    if (payload.locationId) {
      const boundWh = await repo.findWarehouseByLocationId(client, orgId, payload.locationId);
      if (boundWh) {
        throw new ConflictError(`Location is already linked to warehouse "${boundWh.code}".`);
      }
    }

    let location;
    try {
      location = await repo.findOrCreateWarehouseLocation(client, orgId, {
        locationId: payload.locationId || null,
        companyId: payload.companyId || tenantContext.companyId || null,
        branchId: payload.branchId || tenantContext.branchId || null,
        warehouseCode: payload.code,
        warehouseName: payload.name
      });
    } catch (err) {
      if (err && err.code === PG_UNIQUE_VIOLATION) {
        throw new ConflictError(`Linked location code for "${payload.code}" already exists.`);
      }
      throw err;
    }

    if (!location) {
      throw new NotFoundError('Referenced location was not found in active organization.');
    }

    const wh = await repo.insertWarehouse(client, {
      organizationId: orgId,
      companyId: payload.companyId || location.company_id || tenantContext.companyId || null,
      branchId: payload.branchId || location.branch_id || tenantContext.branchId || null,
      locationId: location.id,
      code: payload.code.trim().toUpperCase(),
      name: payload.name.trim(),
      warehouseType: payload.warehouseType,
      pickingStrategy: payload.pickingStrategy,
      restrictToAssignedUsers: Boolean(payload.restrictToAssignedUsers),
      allowPartialTransfers: Boolean(payload.allowPartialTransfers),
      settings: payload.settings || {},
      createdBy: tenantContext.userId || null
    });

    // If restricted access is enabled immediately at creation, grant creator initial capability cleanly
    if (wh.restrict_to_assigned_users && tenantContext.userId) {
      await repo.upsertAccessGrant(client, {
        organizationId: orgId,
        warehouseId: wh.id,
        userId: tenantContext.userId,
        canView: true,
        canManageBins: true,
        canPutaway: true,
        canPick: true,
        canTransferOut: true,
        canTransferIn: true,
        canManageTraceability: true,
        grantedBy: tenantContext.userId,
        notes: 'Initial creator access grant for restricted warehouse'
      });
    }

    if (payload.createDefaultStructure) {
      const zone = await repo.insertBin(client, {
        organizationId: orgId,
        warehouseId: wh.id,
        code: 'ZN-MAIN',
        name: 'Main Storage Zone',
        binLevel: 'ZONE',
        isPickable: false,
        isReceivable: false,
        pickPriority: 500
      });
      await repo.insertBin(client, {
        organizationId: orgId,
        warehouseId: wh.id,
        parentBinId: zone.id,
        code: 'RCV-01',
        name: 'Receiving Dock 01',
        binLevel: 'RECEIVING_DOCK',
        isPickable: false,
        isReceivable: true,
        pickPriority: 900
      });
      await repo.insertBin(client, {
        organizationId: orgId,
        warehouseId: wh.id,
        parentBinId: zone.id,
        code: 'STG-01',
        name: 'Staging Area 01',
        binLevel: 'STAGING',
        isPickable: true,
        isReceivable: true,
        pickPriority: 20
      });
      await repo.insertBin(client, {
        organizationId: orgId,
        warehouseId: wh.id,
        parentBinId: zone.id,
        code: 'PCK-01',
        name: 'Primary Picking Bin 01',
        binLevel: 'BIN',
        isPickable: true,
        isReceivable: true,
        pickPriority: 10
      });
      await repo.insertBin(client, {
        organizationId: orgId,
        warehouseId: wh.id,
        parentBinId: zone.id,
        code: 'QUA-01',
        name: 'Quarantine Hold Area',
        binLevel: 'QUARANTINE',
        isPickable: false,
        isReceivable: true,
        pickPriority: 999
      });
    }

    const hydrated = await repo.findWarehouseById(client, orgId, wh.id);
    const body = domain.serializeWarehouse(hydrated);

    await emitWarehouseAuditAndOutbox(client, tenantContext, {
      action: 'WAREHOUSE_CREATED',
      entityType: 'WAREHOUSE',
      entityId: wh.id,
      summary: `Created warehouse "${body.code}" (${body.warehouseType})`,
      newState: body,
      outboxEventType: 'warehouse.created',
      outboxPayload: { warehouseId: wh.id, code: body.code, locationId: body.locationId },
      context
    });

    return body;
  });
}

async function listWarehouses({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_VIEW,
    tenantCache
  });
  const pagination = parsePaginationQuery(query);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, totalItems } = await repo.listWarehouses(client, tenantContext.organizationId, {
      ...query,
      page: pagination.page,
      pageSize: pagination.pageSize
    });
    return {
      items: rows.map(domain.serializeWarehouse),
      meta: buildPaginationMeta(pagination, totalItems)
    };
  });
}

async function getWarehouseById({ pool, tenantContext, tenantCache = null, warehouseId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const warehouse = await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_VIEW,
      capability: 'can_view'
    });
    const bins = await repo.listBinsForWarehouse(client, tenantContext.organizationId, warehouseId);
    const serializedBins = bins.map(domain.serializeBin);
    const binBalances = await repo.listBinBalancesForWarehouse(
      client,
      tenantContext.organizationId,
      warehouseId
    );
    const grants = await repo.listAccessGrants(client, tenantContext.organizationId, warehouseId);

    return {
      warehouse: domain.serializeWarehouse(warehouse),
      bins: serializedBins,
      binTree: domain.buildBinHierarchyTree(serializedBins),
      binBalances: binBalances.map(domain.serializeBinBalance),
      accessGrants: grants.map(domain.serializeAccessGrant)
    };
  });
}

async function updateWarehouse({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const warehouse = await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_MANAGE
    });

    const updated = await repo.updateWarehouse(
      client,
      tenantContext.organizationId,
      warehouseId,
      payload,
      tenantContext.userId || null
    );
    if (updated.restrict_to_assigned_users && tenantContext.userId) {
      const existingGrant = await repo.findAccessGrant(
        client,
        tenantContext.organizationId,
        warehouseId,
        tenantContext.userId
      );
      if (!existingGrant) {
        await repo.upsertAccessGrant(client, {
          organizationId: tenantContext.organizationId,
          warehouseId,
          userId: tenantContext.userId,
          canView: true,
          canManageBins: true,
          canPutaway: true,
          canPick: true,
          canTransferOut: true,
          canTransferIn: true,
          canManageTraceability: true,
          grantedBy: tenantContext.userId,
          notes: 'Auto-preserved administrator access when enabling warehouse restriction'
        });
      }
    }

    const hydrated = await repo.findWarehouseById(
      client,
      tenantContext.organizationId,
      warehouseId
    );
    const body = domain.serializeWarehouse(hydrated);

    await emitWarehouseAuditAndOutbox(client, tenantContext, {
      action: 'WAREHOUSE_UPDATED',
      entityType: 'WAREHOUSE',
      entityId: warehouseId,
      summary: `Updated warehouse "${body.code}"`,
      previousState: domain.serializeWarehouse(warehouse),
      newState: body,
      context
    });

    return body;
  });
}

async function createBin({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const warehouse = await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_BINS_MANAGE,
      capability: 'can_manage_bins'
    });

    if (payload.parentBinId) {
      const parent = await repo.findBinById(client, orgId, warehouse.id, payload.parentBinId);
      if (!parent) {
        throw new NotFoundError('Parent storage location/bin was not found in this warehouse.');
      }
    }

    let created;
    try {
      created = await repo.insertBin(client, {
        organizationId: orgId,
        warehouseId: warehouse.id,
        parentBinId: payload.parentBinId || null,
        code: payload.code.trim().toUpperCase(),
        name: payload.name.trim(),
        binLevel: payload.binLevel,
        barcode: payload.barcode || null,
        maxCapacityQty: payload.maxCapacityQty ?? null,
        pickPriority: payload.pickPriority,
        isPickable: payload.isPickable,
        isReceivable: payload.isReceivable,
        status: payload.status
      });
    } catch (err) {
      if (err && err.code === PG_UNIQUE_VIOLATION) {
        throw new ConflictError(
          `Bin code "${payload.code}" already exists in warehouse "${warehouse.code}".`
        );
      }
      throw err;
    }

    const body = domain.serializeBin(created);
    await emitWarehouseAuditAndOutbox(client, tenantContext, {
      action: 'WAREHOUSE_BIN_CREATED',
      entityType: 'WAREHOUSE_BIN',
      entityId: created.id,
      summary: `Created ${body.binLevel} "${body.code}" in warehouse "${warehouse.code}"`,
      newState: body,
      context
    });
    return body;
  });
}

async function listBins({ pool, tenantContext, tenantCache = null, warehouseId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_BINS_VIEW,
      capability: 'can_view'
    });
    const bins = await repo.listBinsForWarehouse(client, tenantContext.organizationId, warehouseId);
    const items = bins.map(domain.serializeBin);
    return {
      items,
      tree: domain.buildBinHierarchyTree(items)
    };
  });
}

async function updateBin({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  binId,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_BINS_MANAGE,
      capability: 'can_manage_bins'
    });
    const existing = await repo.findBinById(
      client,
      tenantContext.organizationId,
      warehouseId,
      binId
    );
    if (!existing) throw new NotFoundError('Storage bin was not found in warehouse.');

    const updated = await repo.updateBin(
      client,
      tenantContext.organizationId,
      warehouseId,
      binId,
      payload
    );
    const body = domain.serializeBin(updated);

    await emitWarehouseAuditAndOutbox(client, tenantContext, {
      action: 'WAREHOUSE_BIN_UPDATED',
      entityType: 'WAREHOUSE_BIN',
      entityId: binId,
      summary: `Updated bin "${existing.code}"`,
      previousState: domain.serializeBin(existing),
      newState: body,
      context
    });
    return body;
  });
}

async function upsertAccessGrant({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const warehouse = await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_ACCESS_MANAGE
    });

    const isMember = await repo.verifyOrgMemberExists(client, orgId, payload.userId);
    if (!isMember) {
      throw new NotFoundError('Target user is not an active member of this organization.');
    }

    await repo.upsertAccessGrant(client, {
      organizationId: orgId,
      warehouseId: warehouse.id,
      userId: payload.userId,
      canView: payload.canView,
      canManageBins: payload.canManageBins,
      canPutaway: payload.canPutaway,
      canPick: payload.canPick,
      canTransferOut: payload.canTransferOut,
      canTransferIn: payload.canTransferIn,
      canManageTraceability: payload.canManageTraceability,
      expiresAt: payload.expiresAt || null,
      grantedBy: tenantContext.userId || null,
      notes: payload.notes || null
    });

    const hydrated = await repo.findAccessGrant(client, orgId, warehouse.id, payload.userId);
    const body = domain.serializeAccessGrant(hydrated);

    await emitWarehouseAuditAndOutbox(client, tenantContext, {
      action: 'WAREHOUSE_ACCESS_GRANTED',
      entityType: 'WAREHOUSE_ACCESS_GRANT',
      entityId: hydrated.id,
      summary: `Updated warehouse access on "${warehouse.code}" for user ${payload.userId}`,
      newState: body,
      context
    });
    return body;
  });
}

async function revokeAccessGrant({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const warehouse = await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_ACCESS_MANAGE
    });

    const updated = await repo.revokeAccessGrant(client, {
      organizationId: orgId,
      warehouseId: warehouse.id,
      userId: payload.userId,
      revokedBy: tenantContext.userId || null,
      reason: payload.reason || null
    });
    if (!updated) throw new NotFoundError('Warehouse access grant was not found for user.');

    const hydrated = await repo.findAccessGrant(client, orgId, warehouse.id, payload.userId);
    const body = domain.serializeAccessGrant(hydrated);

    await emitWarehouseAuditAndOutbox(client, tenantContext, {
      action: 'WAREHOUSE_ACCESS_REVOKED',
      entityType: 'WAREHOUSE_ACCESS_GRANT',
      entityId: updated.id,
      summary: `Revoked warehouse access on "${warehouse.code}" for user ${payload.userId}`,
      newState: body,
      context
    });
    return body;
  });
}

async function resolveLineLotAndSerialsInTx(
  client,
  orgId,
  lineInput,
  { createMissingLot = false, actorUserId = null } = {}
) {
  let lot = null;
  if (lineInput.lotId) {
    lot = await repo.findLotById(client, orgId, lineInput.lotId);
    if (!lot || lot.product_id !== lineInput.productId) {
      throw new NotFoundError('Referenced lot/batch was not found for product.');
    }
  } else if (lineInput.batchNumber) {
    domain.assertDatesValidForLot(lineInput.manufactureDate, lineInput.expiryDate);
    if (createMissingLot) {
      lot = await repo.upsertLot(client, {
        organizationId: orgId,
        productId: lineInput.productId,
        variantId: lineInput.variantId || null,
        batchNumber: lineInput.batchNumber,
        manufactureDate: lineInput.manufactureDate || null,
        expiryDate: lineInput.expiryDate || null,
        supplierId: lineInput.supplierId || null,
        qcStatus: 'RELEASED',
        actorUserId
      });
    } else {
      lot = await repo.findLotByBatch(client, orgId, lineInput.productId, lineInput.batchNumber);
    }
  }
  return lot;
}

async function receiveIntoWarehouseInTx(
  client,
  {
    pool,
    tenantContext,
    tenantCache = null,
    warehouseId,
    payload,
    idempotencyKey = null,
    permissionCode = PERMISSIONS.WAREHOUSE_OPERATIONS_EXECUTE,
    context = {}
  }
) {
  const orgId = tenantContext.organizationId;
  const warehouse = await assertWarehouseExistsAndAuthorized({
    pool,
    client,
    tenantContext,
    tenantCache,
    warehouseId,
    permissionCode,
    capability: 'can_putaway',
    requireActiveStatus: true
  });

  const invLines = [];
  const linePlans = [];

  for (const line of payload.lines) {
    const targetBinId = line.binId || payload.destinationBinId || null;
    let targetBin = null;
    if (targetBinId) {
      targetBin = await repo.findBinById(client, orgId, warehouse.id, targetBinId);
    } else {
      targetBin = await repo.findDefaultBinByLevel(client, orgId, warehouse.id, [
        'RECEIVING_DOCK',
        'BIN',
        'STAGING'
      ]);
    }

    const { product, conversions } = await repo.findProductAndConversions(
      client,
      orgId,
      line.productId
    );
    if (!product) throw new NotFoundError('Product was not found.');

    const conv = inventoryDomain.resolveUomConversion({
      enteredQuantity: line.quantity,
      enteredUomId: line.uomId || product.default_uom_id,
      productBaseUomId: product.default_uom_id,
      conversions
    });

    const lot = await resolveLineLotAndSerialsInTx(client, orgId, line, {
      createMissingLot: true,
      actorUserId: tenantContext.userId
    });

    if (targetBin) {
      const fullBin = await repo.findBinById(client, orgId, warehouse.id, targetBin.id);
      domain.assertBinCanReceive(
        fullBin,
        conv.baseQuantity,
        fullBin.current_on_hand_qty || '0.0000'
      );
      targetBin = fullBin;
    }

    const serials = Array.isArray(line.serialNumbers)
      ? line.serialNumbers.map((s) => s.trim()).filter(Boolean)
      : [];
    for (const sn of serials) {
      const dupSerial = await repo.findSerialByNumber(client, orgId, line.productId, sn);
      if (dupSerial) {
        throw new ConflictError(`Serial number "${sn}" already exists for this product.`);
      }
    }

    invLines.push({
      productId: line.productId,
      variantId: line.variantId || null,
      uomId: line.uomId || product.default_uom_id,
      quantity: line.quantity,
      ...(line.unitCost !== undefined && line.unitCost !== null ? { unitCost: line.unitCost } : {}),
      batchNumber: lot?.batch_number || line.batchNumber || null,
      serialNumbers: serials,
      expiryDate: lot?.expiry_date || line.expiryDate || null,
      notes: line.notes || null
    });

    linePlans.push({
      line,
      product,
      conv,
      lot,
      serials,
      targetBin
    });
  }

  // Single authoritative stock receipt via Phase 21 Inventory Engine inside same transaction
  const invResult = await inventoryService.postReceiptInTx(client, tenantContext, {
    payload: {
      destinationLocationId: warehouse.location_id,
      effectiveAt: payload.effectiveAt || undefined,
      referenceType: payload.referenceType || 'WAREHOUSE_RECEIPT',
      referenceId: payload.referenceId || warehouse.id,
      referenceCode: payload.referenceCode || warehouse.code,
      reasonCode: payload.reasonCode || undefined,
      notes: payload.notes || `Warehouse receipt into ${warehouse.code}`,
      idempotencyKey: payload.idempotencyKey || idempotencyKey || undefined,
      lines: invLines
    },
    idempotencyKey: payload.idempotencyKey || idempotencyKey,
    context
  });

  if (invResult.replayed) {
    return { replayed: true, transaction: invResult.body, warehouse };
  }

  const inventoryTx = invResult.body;
  const tasks = [];

  for (const plan of linePlans) {
    if (plan.targetBin) {
      const binBal = await repo.ensureAndLockBinBalance(client, {
        organizationId: orgId,
        warehouseId: warehouse.id,
        binId: plan.targetBin.id,
        productId: plan.product.id,
        variantId: plan.line.variantId || null,
        lotId: plan.lot?.id || null,
        baseUomId: plan.product.default_uom_id
      });
      const nextOnHand = formatQuantity(
        toDecimal(binBal.on_hand_qty || '0').plus(toDecimal(plan.conv.baseQuantity))
      );
      await repo.updateBinBalanceQty(client, {
        organizationId: orgId,
        id: binBal.id,
        onHandQty: nextOnHand,
        reservedQty: binBal.reserved_qty || '0.0000'
      });
    }

    const taskNum = await repo.allocateSequenceNumber(client, orgId, 'TASK', 'TSK');
    const taskRow = await repo.insertTask(client, {
      organizationId: orgId,
      taskNumber: taskNum,
      warehouseId: warehouse.id,
      taskType: 'PUTAWAY',
      status: 'COMPLETED',
      productId: plan.product.id,
      variantId: plan.line.variantId || null,
      uomId: plan.product.default_uom_id,
      plannedQty: plan.conv.baseQuantity,
      completedQty: plan.conv.baseQuantity,
      destinationBinId: plan.targetBin?.id || null,
      lotId: plan.lot?.id || null,
      serialNumbers: plan.serials,
      referenceCode: payload.referenceCode || inventoryTx.transactionNumber,
      inventoryTxId: inventoryTx.id,
      completedBy: tenantContext.userId || null,
      notes: payload.notes || null
    });
    tasks.push(domain.serializeTask(taskRow));

    if (plan.serials.length > 0) {
      for (const sn of plan.serials) {
        const serialRow = await repo.insertSerial(client, {
          organizationId: orgId,
          productId: plan.product.id,
          variantId: plan.line.variantId || null,
          serialNumber: sn,
          lotId: plan.lot?.id || null,
          warehouseId: warehouse.id,
          binId: plan.targetBin?.id || null,
          status: 'IN_STOCK',
          lastTransactionId: inventoryTx.id
        });
        await repo.insertTraceEvent(client, {
          organizationId: orgId,
          productId: plan.product.id,
          variantId: plan.line.variantId || null,
          lotId: plan.lot?.id || null,
          serialId: serialRow.id,
          warehouseId: warehouse.id,
          binId: plan.targetBin?.id || null,
          eventType: 'RECEIVE_PUTAWAY',
          quantityDelta: '1.0000',
          uomId: plan.product.default_uom_id,
          inventoryTxId: inventoryTx.id,
          taskId: taskRow.id,
          actorUserId: tenantContext.userId || null,
          notes: `Received into ${warehouse.code}${plan.targetBin ? ` / ${plan.targetBin.code}` : ''}`
        });
      }
    } else {
      await repo.insertTraceEvent(client, {
        organizationId: orgId,
        productId: plan.product.id,
        variantId: plan.line.variantId || null,
        lotId: plan.lot?.id || null,
        warehouseId: warehouse.id,
        binId: plan.targetBin?.id || null,
        eventType: 'RECEIVE_PUTAWAY',
        quantityDelta: plan.conv.baseQuantity,
        uomId: plan.product.default_uom_id,
        inventoryTxId: inventoryTx.id,
        taskId: taskRow.id,
        actorUserId: tenantContext.userId || null,
        notes: `Received into ${warehouse.code}${plan.targetBin ? ` / ${plan.targetBin.code}` : ''}`
      });
    }
  }

  await emitWarehouseAuditAndOutbox(client, tenantContext, {
    action: 'WAREHOUSE_STOCK_RECEIVED',
    entityType: 'WAREHOUSE',
    entityId: warehouse.id,
    summary: `Received stock via ${inventoryTx.transactionNumber} into warehouse "${warehouse.code}"`,
    newState: { inventoryTransactionId: inventoryTx.id, taskCount: tasks.length },
    context
  });

  return { replayed: false, transaction: inventoryTx, tasks, warehouse };
}

async function receiveIntoWarehouse({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, (client) =>
      receiveIntoWarehouseInTx(client, {
        pool,
        tenantContext,
        tenantCache,
        warehouseId,
        payload,
        idempotencyKey,
        context
      })
    )
  );
}

async function executeBinOperation({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  payload,
  context = {}
}) {
  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const capability = payload.taskType === 'PICK' ? 'can_pick' : 'can_putaway';
      const warehouse = await assertWarehouseExistsAndAuthorized({
        pool,
        client,
        tenantContext,
        tenantCache,
        warehouseId,
        permissionCode: PERMISSIONS.WAREHOUSE_OPERATIONS_EXECUTE,
        capability,
        requireActiveStatus: true
      });

      const { product, conversions } = await repo.findProductAndConversions(
        client,
        orgId,
        payload.productId
      );
      if (!product) throw new NotFoundError('Product was not found.');

      const conv = inventoryDomain.resolveUomConversion({
        enteredQuantity: payload.quantity,
        enteredUomId: payload.uomId || product.default_uom_id,
        productBaseUomId: product.default_uom_id,
        conversions
      });

      const destBin = await repo.findBinById(client, orgId, warehouse.id, payload.destinationBinId);
      domain.assertBinCanReceive(
        destBin,
        conv.baseQuantity,
        destBin?.current_on_hand_qty || '0.0000'
      );

      const lot = await resolveLineLotAndSerialsInTx(client, orgId, payload, {
        createMissingLot: false
      });

      if (payload.taskType === 'PICK') {
        domain.assertLotEligibleForUse(lot, { allowRestrictedLot: false });
      }

      if (payload.taskType === 'PUTAWAY' && !payload.sourceBinId) {
        // Assign previously unbinned warehouse inventory into target bin safely
        const summary = await repo.getProductWarehouseStockSummary(
          client,
          orgId,
          warehouse.id,
          warehouse.location_id,
          product.id,
          payload.variantId || null
        );
        const unassigned = toDecimal(summary.warehouseOnHand).minus(
          toDecimal(summary.assignedInBins)
        );
        const reqDec = toDecimal(conv.baseQuantity);
        if (unassigned.lt(reqDec)) {
          throw new BusinessRuleError(
            `Only ${formatQuantity(unassigned)} base units are pending put-away in warehouse "${warehouse.code}" (requested ${conv.baseQuantity}).`
          );
        }
      } else {
        if (!payload.sourceBinId) {
          throw new BusinessRuleError(`sourceBinId is required for ${payload.taskType}.`);
        }
        if (payload.sourceBinId === payload.destinationBinId) {
          throw new BusinessRuleError('Destination bin must differ from source bin.');
        }

        const srcBin = await repo.findBinById(client, orgId, warehouse.id, payload.sourceBinId);
        if (payload.taskType === 'PICK') {
          domain.assertBinCanPick(srcBin, { allowQuarantineBin: false });
        } else {
          if (!srcBin || srcBin.status !== 'ACTIVE') {
            throw new BusinessRuleError('Source bin must be active inside the warehouse.');
          }
        }

        const srcBal = await repo.ensureAndLockBinBalance(client, {
          organizationId: orgId,
          warehouseId: warehouse.id,
          binId: srcBin.id,
          productId: product.id,
          variantId: payload.variantId || null,
          lotId: lot?.id || null,
          baseUomId: product.default_uom_id
        });
        const availSrc = toDecimal(srcBal.on_hand_qty || '0').minus(
          toDecimal(srcBal.reserved_qty || '0')
        );
        const reqDec = toDecimal(conv.baseQuantity);
        if (availSrc.lt(reqDec)) {
          throw new BusinessRuleError(
            `Insufficient available stock in source bin "${srcBin.code}": requested ${conv.baseQuantity}, available ${formatQuantity(availSrc)}.`
          );
        }

        await repo.updateBinBalanceQty(client, {
          organizationId: orgId,
          id: srcBal.id,
          onHandQty: formatQuantity(toDecimal(srcBal.on_hand_qty).minus(reqDec)),
          reservedQty: srcBal.reserved_qty || '0.0000'
        });
      }

      const destBal = await repo.ensureAndLockBinBalance(client, {
        organizationId: orgId,
        warehouseId: warehouse.id,
        binId: destBin.id,
        productId: product.id,
        variantId: payload.variantId || null,
        lotId: lot?.id || null,
        baseUomId: product.default_uom_id
      });
      await repo.updateBinBalanceQty(client, {
        organizationId: orgId,
        id: destBal.id,
        onHandQty: formatQuantity(
          toDecimal(destBal.on_hand_qty || '0').plus(toDecimal(conv.baseQuantity))
        ),
        reservedQty: destBal.reserved_qty || '0.0000'
      });

      const taskNum = await repo.allocateSequenceNumber(client, orgId, 'TASK', 'TSK');
      const taskRow = await repo.insertTask(client, {
        organizationId: orgId,
        taskNumber: taskNum,
        warehouseId: warehouse.id,
        taskType: payload.taskType,
        status: 'COMPLETED',
        productId: product.id,
        variantId: payload.variantId || null,
        uomId: product.default_uom_id,
        plannedQty: conv.baseQuantity,
        completedQty: conv.baseQuantity,
        sourceBinId: payload.sourceBinId || null,
        destinationBinId: destBin.id,
        lotId: lot?.id || null,
        serialNumbers: payload.serialNumbers || [],
        referenceCode: payload.referenceCode || null,
        completedBy: tenantContext.userId || null,
        notes: payload.notes || null
      });

      const serials = Array.isArray(payload.serialNumbers) ? payload.serialNumbers : [];
      if (serials.length > 0) {
        for (const sn of serials) {
          const sRow = await repo.findSerialByNumber(client, orgId, product.id, sn);
          if (!sRow) {
            throw new NotFoundError(`Serial "${sn}" was not found for product "${product.sku}".`);
          }
          if (sRow.current_warehouse_id !== warehouse.id) {
            throw new BusinessRuleError(
              `Serial "${sn}" is not currently in warehouse "${warehouse.code}".`
            );
          }
          await repo.updateSerialLocationAndStatus(client, {
            organizationId: orgId,
            serialId: sRow.id,
            binId: destBin.id,
            status: destBin.bin_level === 'QUARANTINE' ? 'QUARANTINED' : 'IN_STOCK'
          });
          await repo.insertTraceEvent(client, {
            organizationId: orgId,
            productId: product.id,
            variantId: payload.variantId || null,
            lotId: lot?.id || sRow.lot_id || null,
            serialId: sRow.id,
            warehouseId: warehouse.id,
            binId: destBin.id,
            eventType: `BIN_${payload.taskType}`,
            quantityDelta: '1.0000',
            uomId: product.default_uom_id,
            taskId: taskRow.id,
            actorUserId: tenantContext.userId || null,
            notes: `Moved to bin ${destBin.code}`
          });
        }
      } else {
        await repo.insertTraceEvent(client, {
          organizationId: orgId,
          productId: product.id,
          variantId: payload.variantId || null,
          lotId: lot?.id || null,
          warehouseId: warehouse.id,
          binId: destBin.id,
          eventType: `BIN_${payload.taskType}`,
          quantityDelta: conv.baseQuantity,
          uomId: product.default_uom_id,
          taskId: taskRow.id,
          actorUserId: tenantContext.userId || null,
          notes: `Placed in bin ${destBin.code}`
        });
      }

      await emitWarehouseAuditAndOutbox(client, tenantContext, {
        action: `WAREHOUSE_${payload.taskType}_COMPLETED`,
        entityType: 'WAREHOUSE_TASK',
        entityId: taskRow.id,
        summary: `Completed ${payload.taskType} ${taskNum} inside "${warehouse.code}"`,
        newState: domain.serializeTask(taskRow),
        context
      });

      return domain.serializeTask(taskRow);
    })
  );
}

async function pickAndIssueFromWarehouseInTx(
  client,
  {
    pool,
    tenantContext,
    tenantCache = null,
    warehouseId,
    payload,
    idempotencyKey = null,
    permissionCode = PERMISSIONS.WAREHOUSE_OPERATIONS_EXECUTE,
    context = {}
  }
) {
  const orgId = tenantContext.organizationId;
  const warehouse = await assertWarehouseExistsAndAuthorized({
    pool,
    client,
    tenantContext,
    tenantCache,
    warehouseId,
    permissionCode,
    capability: 'can_pick',
    requireActiveStatus: true
  });

  const invLines = [];
  const deductions = [];

  for (const line of payload.lines) {
    const { product, conversions } = await repo.findProductAndConversions(
      client,
      orgId,
      line.productId
    );
    if (!product) throw new NotFoundError('Product was not found.');

    const conv = inventoryDomain.resolveUomConversion({
      enteredQuantity: line.quantity,
      enteredUomId: line.uomId || product.default_uom_id,
      productBaseUomId: product.default_uom_id,
      conversions
    });

    const lot = await resolveLineLotAndSerialsInTx(client, orgId, line, {
      createMissingLot: false
    });
    domain.assertLotEligibleForUse(lot, { allowRestrictedLot: false });

    const binId = line.sourceBinId || payload.sourceBinId || null;
    if (binId) {
      const srcBin = await repo.findBinById(client, orgId, warehouse.id, binId);
      domain.assertBinCanPick(srcBin, { allowQuarantineBin: false });

      const binBal = await repo.ensureAndLockBinBalance(client, {
        organizationId: orgId,
        warehouseId: warehouse.id,
        binId: srcBin.id,
        productId: product.id,
        variantId: line.variantId || null,
        lotId: lot?.id || null,
        baseUomId: product.default_uom_id
      });
      const avail = toDecimal(binBal.on_hand_qty || '0').minus(
        toDecimal(binBal.reserved_qty || '0')
      );
      if (avail.lt(toDecimal(conv.baseQuantity))) {
        throw new BusinessRuleError(
          `Insufficient available stock in bin "${srcBin.code}": requested ${conv.baseQuantity}, available ${formatQuantity(avail)}.`
        );
      }

      deductions.push({
        binBal,
        srcBin,
        product,
        conv,
        lot,
        line
      });
    } else {
      // Guided FEFO/FIFO pick across eligible bins
      const candidates = await repo.listBinBalancesForWarehouse(client, orgId, warehouse.id, {
        productId: product.id,
        variantId: line.variantId || null
      });
      const plan = domain.computeFefoFifoPickPlan({
        strategy: warehouse.picking_strategy,
        candidates,
        requestedBaseQty: conv.baseQuantity
      });
      if (!plan.fullySatisfied) {
        throw new BusinessRuleError(
          `Insufficient eligible pickable bin stock for "${product.sku}" in warehouse "${warehouse.code}" (shortfall ${plan.shortfallQty}).`
        );
      }
      for (const alloc of plan.allocations) {
        const allocBal = await repo.ensureAndLockBinBalance(client, {
          organizationId: orgId,
          warehouseId: warehouse.id,
          binId: alloc.binId,
          productId: product.id,
          variantId: line.variantId || null,
          lotId: alloc.lotId || null,
          baseUomId: product.default_uom_id
        });
        deductions.push({
          binBal: allocBal,
          srcBin: { id: alloc.binId, code: alloc.binCode },
          product,
          conv: { ...conv, baseQuantity: alloc.allocatedQty },
          lot: alloc.lotId ? { id: alloc.lotId, batch_number: alloc.batchNumber } : null,
          line
        });
      }
    }

    const serials = Array.isArray(line.serialNumbers)
      ? line.serialNumbers.map((s) => s.trim()).filter(Boolean)
      : [];
    for (const sn of serials) {
      const sRow = await repo.findSerialByNumber(client, orgId, product.id, sn);
      if (!sRow) throw new NotFoundError(`Serial "${sn}" not found.`);
      if (sRow.current_warehouse_id !== warehouse.id || sRow.status !== 'IN_STOCK') {
        throw new BusinessRuleError(
          `Serial "${sn}" is ${sRow.status} and not available for issue in "${warehouse.code}".`
        );
      }
      if (sRow.lot_id) {
        const serialLot = await repo.findLotById(client, orgId, sRow.lot_id);
        domain.assertLotEligibleForUse(serialLot, { allowRestrictedLot: false });
      }
    }

    invLines.push({
      productId: product.id,
      variantId: line.variantId || null,
      uomId: line.uomId || product.default_uom_id,
      quantity: line.quantity,
      reservationId: line.reservationId || undefined,
      batchNumber: lot?.batch_number || line.batchNumber || null,
      serialNumbers: serials
    });
  }

  const invResult = await inventoryService.postIssueInTx(client, tenantContext, {
    payload: {
      sourceLocationId: warehouse.location_id,
      effectiveAt: payload.effectiveAt || undefined,
      referenceType: payload.referenceType || 'WAREHOUSE_PICK_ISSUE',
      referenceId: payload.referenceId || warehouse.id,
      referenceCode: payload.referenceCode || warehouse.code,
      reasonCode: payload.reasonCode || 'WAREHOUSE_ISSUE',
      notes: payload.notes || `Warehouse pick & issue from ${warehouse.code}`,
      idempotencyKey: payload.idempotencyKey || idempotencyKey || undefined,
      lines: invLines
    },
    idempotencyKey: payload.idempotencyKey || idempotencyKey,
    context
  });

  if (invResult.replayed) {
    return { replayed: true, transaction: invResult.body, warehouse };
  }

  const inventoryTx = invResult.body;
  for (const d of deductions) {
    await repo.updateBinBalanceQty(client, {
      organizationId: orgId,
      id: d.binBal.id,
      onHandQty: formatQuantity(
        toDecimal(d.binBal.on_hand_qty).minus(toDecimal(d.conv.baseQuantity))
      ),
      reservedQty: d.binBal.reserved_qty || '0.0000'
    });

    const serials = Array.isArray(d.line.serialNumbers) ? d.line.serialNumbers : [];
    if (serials.length > 0) {
      for (const sn of serials) {
        const sRow = await repo.findSerialByNumber(client, orgId, d.product.id, sn);
        await repo.updateSerialLocationAndStatus(client, {
          organizationId: orgId,
          serialId: sRow.id,
          warehouseId: null,
          binId: null,
          status: 'ISSUED',
          lastTransactionId: inventoryTx.id
        });
        await repo.insertTraceEvent(client, {
          organizationId: orgId,
          productId: d.product.id,
          variantId: d.line.variantId || null,
          lotId: d.lot?.id || sRow.lot_id || null,
          serialId: sRow.id,
          warehouseId: warehouse.id,
          binId: d.srcBin.id,
          eventType: 'PICK_ISSUE',
          quantityDelta: '-1.0000',
          uomId: d.product.default_uom_id,
          inventoryTxId: inventoryTx.id,
          actorUserId: tenantContext.userId || null,
          notes: `Issued from ${warehouse.code} / ${d.srcBin.code}`
        });
      }
    } else {
      await repo.insertTraceEvent(client, {
        organizationId: orgId,
        productId: d.product.id,
        variantId: d.line.variantId || null,
        lotId: d.lot?.id || null,
        warehouseId: warehouse.id,
        binId: d.srcBin.id,
        eventType: 'PICK_ISSUE',
        quantityDelta: `-${d.conv.baseQuantity}`,
        uomId: d.product.default_uom_id,
        inventoryTxId: inventoryTx.id,
        actorUserId: tenantContext.userId || null,
        notes: `Picked & issued from ${warehouse.code} / ${d.srcBin.code}`
      });
    }
  }

  return { replayed: false, transaction: inventoryTx, warehouse };
}

async function pickAndIssueFromWarehouse({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, (client) =>
      pickAndIssueFromWarehouseInTx(client, {
        pool,
        tenantContext,
        tenantCache,
        warehouseId,
        payload,
        idempotencyKey,
        context
      })
    )
  );
}

async function suggestPickAllocation({
  pool,
  tenantContext,
  tenantCache = null,
  warehouseId,
  query
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const warehouse = await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_VIEW,
      capability: 'can_view'
    });

    const candidates = await repo.listBinBalancesForWarehouse(client, orgId, warehouse.id, {
      productId: query.productId,
      variantId: query.variantId || null
    });

    return domain.computeFefoFifoPickPlan({
      strategy: warehouse.picking_strategy,
      candidates,
      requestedBaseQty: query.quantity
    });
  });
}

async function createWarehouseTransfer({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const srcWh = await assertWarehouseExistsAndAuthorized({
        pool,
        client,
        tenantContext,
        tenantCache,
        warehouseId: payload.sourceWarehouseId,
        permissionCode: PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE,
        capability: 'can_transfer_out',
        requireActiveStatus: true
      });
      const destWh = await assertWarehouseExistsAndAuthorized({
        pool,
        client,
        tenantContext,
        tenantCache,
        warehouseId: payload.destinationWarehouseId,
        permissionCode: PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE,
        capability: 'can_transfer_in',
        requireActiveStatus: true
      });

      const resolvedLines = [];
      for (let i = 0; i < payload.lines.length; i++) {
        const line = payload.lines[i];
        const { product, conversions } = await repo.findProductAndConversions(
          client,
          orgId,
          line.productId
        );
        if (!product) throw new NotFoundError('Transfer line product was not found.');

        const uomId = line.uomId || product.default_uom_id;
        inventoryDomain.resolveUomConversion({
          enteredQuantity: line.quantity,
          enteredUomId: uomId,
          productBaseUomId: product.default_uom_id,
          conversions
        });

        const lot = await resolveLineLotAndSerialsInTx(client, orgId, line, {
          createMissingLot: false
        });
        domain.assertLotEligibleForUse(lot, { allowRestrictedLot: false });

        if (line.sourceBinId) {
          const srcBin = await repo.findBinById(client, orgId, srcWh.id, line.sourceBinId);
          domain.assertBinCanPick(srcBin, { allowQuarantineBin: false });
        }
        if (line.destinationBinId) {
          const destBin = await repo.findBinById(client, orgId, destWh.id, line.destinationBinId);
          if (!destBin || destBin.status !== 'ACTIVE' || !destBin.is_receivable) {
            throw new BusinessRuleError('Destination bin must be active and receivable.');
          }
        }

        resolvedLines.push({
          lineNumber: i + 1,
          product,
          uomId,
          line,
          lot
        });
      }

      const trfNum = await repo.allocateSequenceNumber(client, orgId, 'TRANSFER', 'WTRF');
      const initialStatus = payload.submitForApproval ? 'REQUESTED' : 'DRAFT';
      const trfRow = await repo.insertTransfer(client, {
        organizationId: orgId,
        transferNumber: trfNum,
        sourceWarehouseId: srcWh.id,
        destinationWarehouseId: destWh.id,
        transferMode: payload.transferMode,
        status: initialStatus,
        priority: payload.priority,
        expectedDeliveryAt: payload.expectedDeliveryAt || null,
        requestedBy: tenantContext.userId || null,
        notes: payload.notes || null,
        idempotencyKey: payload.idempotencyKey || null
      });

      for (const item of resolvedLines) {
        await repo.insertTransferLine(client, {
          organizationId: orgId,
          transferId: trfRow.id,
          lineNumber: item.lineNumber,
          productId: item.product.id,
          variantId: item.line.variantId || null,
          uomId: item.uomId,
          requestedQty: item.line.quantity,
          sourceBinId: item.line.sourceBinId || null,
          destinationBinId: item.line.destinationBinId || null,
          lotId: item.lot?.id || null,
          batchNumber: item.lot?.batch_number || item.line.batchNumber || null,
          serialNumbers: item.line.serialNumbers || [],
          expiryDate: item.lot?.expiry_date || item.line.expiryDate || null,
          notes: item.line.notes || null
        });
      }

      const hydrated = await repo.findTransferById(client, orgId, trfRow.id);
      const lines = await repo.listTransferLines(client, orgId, trfRow.id);
      const body = domain.serializeTransfer(hydrated, lines);

      await emitWarehouseAuditAndOutbox(client, tenantContext, {
        action: 'WAREHOUSE_TRANSFER_CREATED',
        entityType: 'WAREHOUSE_TRANSFER',
        entityId: trfRow.id,
        summary: `Created ${payload.transferMode} warehouse transfer ${trfNum} (${srcWh.code} -> ${destWh.code})`,
        newState: body,
        context
      });

      return body;
    })
  );
}

async function decideWarehouseTransfer({
  pool,
  tenantContext,
  tenantCache = null,
  transferId,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const trfRow = await repo.findTransferById(client, orgId, transferId, { forUpdate: true });
    if (!trfRow) throw new NotFoundError('Warehouse transfer was not found.');

    const srcWh = await repo.findWarehouseById(client, orgId, trfRow.source_warehouse_id);

    if (payload.action === 'CANCEL') {
      await assertWarehousePermitted({
        pool,
        client,
        tenantContext,
        tenantCache,
        warehouse: srcWh,
        permissionCode: PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE,
        capability: 'can_transfer_out'
      });
      if (!['DRAFT', 'REQUESTED', 'APPROVED'].includes(trfRow.status)) {
        throw new ConflictError(
          `Transfer "${trfRow.transfer_number}" cannot be cancelled from ${trfRow.status}.`
        );
      }
      await repo.updateTransferState(client, {
        organizationId: orgId,
        transferId: trfRow.id,
        status: 'CANCELLED',
        rejectionReason: payload.reason || null
      });
    } else {
      await assertWarehousePermitted({
        pool,
        client,
        tenantContext,
        tenantCache,
        warehouse: srcWh,
        permissionCode: PERMISSIONS.WAREHOUSE_TRANSFERS_APPROVE
      });
      if (!['DRAFT', 'REQUESTED'].includes(trfRow.status)) {
        throw new ConflictError(
          `Transfer "${trfRow.transfer_number}" is already ${trfRow.status}.`
        );
      }
      if (
        payload.action === 'APPROVE' &&
        tenantContext.userId &&
        trfRow.requested_by === tenantContext.userId
      ) {
        throw new ForbiddenError(
          'Separation of Duties violation (SOD_WAREHOUSE_TRANSFER_APPROVAL): requester cannot self-approve warehouse transfer.'
        );
      }
      await repo.updateTransferState(client, {
        organizationId: orgId,
        transferId: trfRow.id,
        status: payload.action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        approvedBy: payload.action === 'APPROVE' ? tenantContext.userId || null : null,
        rejectedBy: payload.action === 'REJECT' ? tenantContext.userId || null : null,
        rejectionReason: payload.reason || null
      });
    }

    const fresh = await repo.findTransferById(client, orgId, trfRow.id);
    const lines = await repo.listTransferLines(client, orgId, trfRow.id);
    const body = domain.serializeTransfer(fresh, lines);

    await emitWarehouseAuditAndOutbox(client, tenantContext, {
      action: `WAREHOUSE_TRANSFER_${payload.action}`,
      entityType: 'WAREHOUSE_TRANSFER',
      entityId: trfRow.id,
      summary: `Transfer ${trfRow.transfer_number} transitioned to ${body.status}`,
      newState: body,
      context
    });
    return body;
  });
}

async function dispatchWarehouseTransfer({
  pool,
  tenantContext,
  tenantCache = null,
  transferId,
  payload = {},
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const trfRow = await repo.findTransferById(client, orgId, transferId, { forUpdate: true });
      if (!trfRow) throw new NotFoundError('Warehouse transfer was not found.');

      const srcWh = await assertWarehouseExistsAndAuthorized({
        pool,
        client,
        tenantContext,
        tenantCache,
        warehouseId: trfRow.source_warehouse_id,
        permissionCode: PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE,
        capability: 'can_transfer_out',
        requireActiveStatus: true
      });
      const destWh = await assertWarehouseExistsAndAuthorized({
        pool,
        client,
        tenantContext,
        tenantCache,
        warehouseId: trfRow.destination_warehouse_id,
        permissionCode: PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE,
        capability: 'can_transfer_in',
        requireActiveStatus: true
      });

      if (trfRow.status !== 'APPROVED') {
        throw new ConflictError(
          `Transfer "${trfRow.transfer_number}" must be APPROVED before dispatch (current: ${trfRow.status}).`
        );
      }

      const lines = await repo.listTransferLines(client, orgId, trfRow.id);
      const invLines = [];
      const linePlan = [];

      for (const tl of lines) {
        const { product, conversions } = await repo.findProductAndConversions(
          client,
          orgId,
          tl.product_id
        );
        const conv = inventoryDomain.resolveUomConversion({
          enteredQuantity: tl.requested_qty,
          enteredUomId: tl.uom_id,
          productBaseUomId: product.default_uom_id,
          conversions
        });

        const lot = tl.lot_id ? await repo.findLotById(client, orgId, tl.lot_id) : null;
        domain.assertLotEligibleForUse(lot, { allowRestrictedLot: false });

        if (tl.source_bin_id) {
          const srcBin = await repo.findBinById(client, orgId, srcWh.id, tl.source_bin_id);
          domain.assertBinCanPick(srcBin, { allowQuarantineBin: false });
          const binBal = await repo.ensureAndLockBinBalance(client, {
            organizationId: orgId,
            warehouseId: srcWh.id,
            binId: srcBin.id,
            productId: product.id,
            variantId: tl.variant_id || null,
            lotId: lot?.id || null,
            baseUomId: product.default_uom_id
          });
          const avail = toDecimal(binBal.on_hand_qty).minus(toDecimal(binBal.reserved_qty));
          if (avail.lt(toDecimal(conv.baseQuantity))) {
            throw new BusinessRuleError(
              `Insufficient bin stock in "${srcBin.code}" to dispatch line ${tl.line_number}.`
            );
          }
          await repo.updateBinBalanceQty(client, {
            organizationId: orgId,
            id: binBal.id,
            onHandQty: formatQuantity(
              toDecimal(binBal.on_hand_qty).minus(toDecimal(conv.baseQuantity))
            ),
            reservedQty: binBal.reserved_qty || '0.0000'
          });
        }

        const serials = Array.isArray(tl.serial_numbers) ? tl.serial_numbers : [];
        for (const sn of serials) {
          const sRow = await repo.findSerialByNumber(client, orgId, product.id, sn);
          if (!sRow || sRow.current_warehouse_id !== srcWh.id || sRow.status !== 'IN_STOCK') {
            throw new BusinessRuleError(
              `Serial "${sn}" is unavailable in source warehouse "${srcWh.code}".`
            );
          }
        }

        invLines.push({
          productId: product.id,
          variantId: tl.variant_id || null,
          uomId: tl.uom_id,
          quantity: tl.requested_qty,
          batchNumber: lot?.batch_number || tl.batch_number || null,
          serialNumbers: serials,
          expiryDate: lot?.expiry_date || tl.expiry_date || null
        });
        linePlan.push({ tl, product, conv, lot, serials });
      }

      const targetLocationId =
        trfRow.transfer_mode === 'TWO_STEP'
          ? (await repo.ensureSystemTransitLocation(client, orgId)).id
          : destWh.location_id;

      const invResult = await inventoryService.postTransferInTx(client, tenantContext, {
        payload: {
          sourceLocationId: srcWh.location_id,
          destinationLocationId: targetLocationId,
          referenceType: 'WAREHOUSE_TRANSFER',
          referenceId: trfRow.id,
          referenceCode: trfRow.transfer_number,
          reasonCode: trfRow.transfer_mode === 'TWO_STEP' ? 'TRANSFER_DISPATCH' : 'DIRECT_TRANSFER',
          notes: payload.notes || `Dispatch transfer ${trfRow.transfer_number}`,
          idempotencyKey: payload.idempotencyKey || idempotencyKey || undefined,
          lines: invLines
        },
        idempotencyKey: payload.idempotencyKey || idempotencyKey,
        context
      });
      const dispatchTx = invResult.body;

      for (const item of linePlan) {
        const isDirect = trfRow.transfer_mode === 'DIRECT';
        await repo.updateTransferLineQuantities(client, {
          organizationId: orgId,
          lineId: item.tl.id,
          dispatchedQty: item.tl.requested_qty,
          receivedQty: isDirect ? item.tl.requested_qty : '0.0000'
        });

        let directDestBin = null;
        if (isDirect && item.tl.destination_bin_id) {
          directDestBin = await repo.findBinById(
            client,
            orgId,
            destWh.id,
            item.tl.destination_bin_id
          );
          domain.assertBinCanReceive(
            directDestBin,
            item.conv.baseQuantity,
            directDestBin?.current_on_hand_qty || '0.0000'
          );
          const destBal = await repo.ensureAndLockBinBalance(client, {
            organizationId: orgId,
            warehouseId: destWh.id,
            binId: directDestBin.id,
            productId: item.product.id,
            variantId: item.tl.variant_id || null,
            lotId: item.lot?.id || null,
            baseUomId: item.product.default_uom_id
          });
          await repo.updateBinBalanceQty(client, {
            organizationId: orgId,
            id: destBal.id,
            onHandQty: formatQuantity(
              toDecimal(destBal.on_hand_qty || '0').plus(toDecimal(item.conv.baseQuantity))
            ),
            reservedQty: destBal.reserved_qty || '0.0000'
          });
        }

        for (const sn of item.serials) {
          const sRow = await repo.findSerialByNumber(client, orgId, item.product.id, sn);
          await repo.updateSerialLocationAndStatus(client, {
            organizationId: orgId,
            serialId: sRow.id,
            warehouseId: isDirect ? destWh.id : null,
            binId: isDirect ? directDestBin?.id || null : null,
            status: isDirect ? 'IN_STOCK' : 'IN_TRANSIT',
            lastTransactionId: dispatchTx.id
          });
          await repo.insertTraceEvent(client, {
            organizationId: orgId,
            productId: item.product.id,
            variantId: item.tl.variant_id || null,
            lotId: item.lot?.id || sRow.lot_id || null,
            serialId: sRow.id,
            warehouseId: srcWh.id,
            binId: item.tl.source_bin_id || null,
            eventType: isDirect ? 'DIRECT_TRANSFER' : 'TRANSFER_DISPATCH',
            quantityDelta: '-1.0000',
            uomId: item.product.default_uom_id,
            inventoryTxId: dispatchTx.id,
            transferId: trfRow.id,
            actorUserId: tenantContext.userId || null,
            notes: `Dispatched from ${srcWh.code} toward ${destWh.code}`
          });
        }

        if (item.serials.length === 0) {
          await repo.insertTraceEvent(client, {
            organizationId: orgId,
            productId: item.product.id,
            variantId: item.tl.variant_id || null,
            lotId: item.lot?.id || null,
            warehouseId: srcWh.id,
            binId: item.tl.source_bin_id || null,
            eventType: isDirect ? 'DIRECT_TRANSFER' : 'TRANSFER_DISPATCH',
            quantityDelta: `-${item.conv.baseQuantity}`,
            uomId: item.product.default_uom_id,
            inventoryTxId: dispatchTx.id,
            transferId: trfRow.id,
            actorUserId: tenantContext.userId || null,
            notes: `Dispatched from ${srcWh.code} toward ${destWh.code}`
          });
        }
      }

      const nextStatus = trfRow.transfer_mode === 'DIRECT' ? 'RECEIVED' : 'DISPATCHED';
      await repo.updateTransferState(client, {
        organizationId: orgId,
        transferId: trfRow.id,
        status: nextStatus,
        dispatchedBy: tenantContext.userId || null,
        dispatchInventoryTxId: dispatchTx.id,
        receivedBy: trfRow.transfer_mode === 'DIRECT' ? tenantContext.userId || null : null
      });

      const fresh = await repo.findTransferById(client, orgId, trfRow.id);
      const updatedLines = await repo.listTransferLines(client, orgId, trfRow.id);
      const body = domain.serializeTransfer(fresh, updatedLines);

      await emitWarehouseAuditAndOutbox(client, tenantContext, {
        action: 'WAREHOUSE_TRANSFER_DISPATCHED',
        entityType: 'WAREHOUSE_TRANSFER',
        entityId: trfRow.id,
        summary: `Dispatched warehouse transfer ${trfRow.transfer_number} (${srcWh.code} -> ${destWh.code})`,
        newState: body,
        context
      });
      return body;
    })
  );
}

async function receiveWarehouseTransfer({
  pool,
  tenantContext,
  tenantCache = null,
  transferId,
  payload = {},
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const trfRow = await repo.findTransferById(client, orgId, transferId, { forUpdate: true });
      if (!trfRow) throw new NotFoundError('Warehouse transfer was not found.');

      const destWh = await assertWarehouseExistsAndAuthorized({
        pool,
        client,
        tenantContext,
        tenantCache,
        warehouseId: trfRow.destination_warehouse_id,
        permissionCode: PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE,
        capability: 'can_transfer_in',
        requireActiveStatus: true
      });

      if (!['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(trfRow.status)) {
        throw new ConflictError(
          `Transfer "${trfRow.transfer_number}" cannot be received from status "${trfRow.status}".`
        );
      }

      const lines = await repo.listTransferLines(client, orgId, trfRow.id);
      const explicitMap = new Map((payload.lines || []).map((l) => [l.lineId, l]));

      const invLines = [];
      const receivePlans = [];

      for (const tl of lines) {
        const remainingInEnteredUom = toDecimal(tl.dispatched_qty).minus(
          toDecimal(tl.received_qty)
        );
        if (remainingInEnteredUom.lte(0)) continue;

        const override = explicitMap.get(tl.id);
        if (payload.lines && payload.lines.length > 0 && !override) continue;

        const recvQtyStr = override
          ? override.receiveQuantity
          : formatQuantity(remainingInEnteredUom);
        if (toDecimal(recvQtyStr).gt(remainingInEnteredUom)) {
          throw new BusinessRuleError(
            `Receive quantity (${recvQtyStr}) exceeds remaining dispatched quantity (${formatQuantity(remainingInEnteredUom)}) on line ${tl.line_number}.`
          );
        }

        if (!destWh.allow_partial_transfers && toDecimal(recvQtyStr).lt(remainingInEnteredUom)) {
          throw new BusinessRuleError(`Partial transfer receipt is disabled on "${destWh.code}".`);
        }

        const { product, conversions } = await repo.findProductAndConversions(
          client,
          orgId,
          tl.product_id
        );
        const conv = inventoryDomain.resolveUomConversion({
          enteredQuantity: recvQtyStr,
          enteredUomId: tl.uom_id,
          productBaseUomId: product.default_uom_id,
          conversions
        });

        let destBin = null;
        const binId = override?.destinationBinId || tl.destination_bin_id || null;
        if (binId) {
          destBin = await repo.findBinById(client, orgId, destWh.id, binId);
          domain.assertBinCanReceive(
            destBin,
            conv.baseQuantity,
            destBin?.current_on_hand_qty || '0.0000'
          );
        } else {
          destBin = await repo.findDefaultBinByLevel(client, orgId, destWh.id, [
            'RECEIVING_DOCK',
            'BIN',
            'STAGING'
          ]);
        }

        const serials =
          Array.isArray(tl.serial_numbers) &&
          toDecimal(recvQtyStr).eq(remainingInEnteredUom) &&
          toDecimal(tl.received_qty).eq(0)
            ? tl.serial_numbers
            : [];

        invLines.push({
          productId: product.id,
          variantId: tl.variant_id || null,
          uomId: tl.uom_id,
          quantity: recvQtyStr,
          batchNumber: tl.batch_number || null,
          serialNumbers: serials,
          expiryDate: tl.expiry_date || null
        });
        receivePlans.push({
          tl,
          recvQtyStr,
          product,
          conv,
          destBin,
          serials
        });
      }

      if (invLines.length === 0) {
        throw new BusinessRuleError('No open dispatched transfer lines left to receive.');
      }

      const transitLocation = await repo.ensureSystemTransitLocation(client, orgId);
      const invResult = await inventoryService.postTransferInTx(client, tenantContext, {
        payload: {
          sourceLocationId: transitLocation.id,
          destinationLocationId: destWh.location_id,
          referenceType: 'WAREHOUSE_TRANSFER_RECEIVE',
          referenceId: trfRow.id,
          referenceCode: trfRow.transfer_number,
          reasonCode: 'TRANSFER_RECEIVE',
          notes: payload.notes || `Receive transfer ${trfRow.transfer_number} into ${destWh.code}`,
          idempotencyKey: payload.idempotencyKey || idempotencyKey || undefined,
          lines: invLines
        },
        idempotencyKey: payload.idempotencyKey || idempotencyKey,
        context
      });
      const receiveTx = invResult.body;

      for (const plan of receivePlans) {
        const nextReceived = formatQuantity(
          toDecimal(plan.tl.received_qty).plus(toDecimal(plan.recvQtyStr))
        );
        await repo.updateTransferLineQuantities(client, {
          organizationId: orgId,
          lineId: plan.tl.id,
          receivedQty: nextReceived
        });

        if (plan.destBin) {
          const destBal = await repo.ensureAndLockBinBalance(client, {
            organizationId: orgId,
            warehouseId: destWh.id,
            binId: plan.destBin.id,
            productId: plan.product.id,
            variantId: plan.tl.variant_id || null,
            lotId: plan.tl.lot_id || null,
            baseUomId: plan.product.default_uom_id
          });
          await repo.updateBinBalanceQty(client, {
            organizationId: orgId,
            id: destBal.id,
            onHandQty: formatQuantity(
              toDecimal(destBal.on_hand_qty || '0').plus(toDecimal(plan.conv.baseQuantity))
            ),
            reservedQty: destBal.reserved_qty || '0.0000'
          });
        }

        for (const sn of plan.serials) {
          const sRow = await repo.findSerialByNumber(client, orgId, plan.product.id, sn);
          if (sRow) {
            await repo.updateSerialLocationAndStatus(client, {
              organizationId: orgId,
              serialId: sRow.id,
              warehouseId: destWh.id,
              binId: plan.destBin?.id || null,
              status: 'IN_STOCK',
              lastTransactionId: receiveTx.id
            });
            await repo.insertTraceEvent(client, {
              organizationId: orgId,
              productId: plan.product.id,
              variantId: plan.tl.variant_id || null,
              lotId: plan.tl.lot_id || sRow.lot_id || null,
              serialId: sRow.id,
              warehouseId: destWh.id,
              binId: plan.destBin?.id || null,
              eventType: 'TRANSFER_RECEIVE',
              quantityDelta: '1.0000',
              uomId: plan.product.default_uom_id,
              inventoryTxId: receiveTx.id,
              transferId: trfRow.id,
              actorUserId: tenantContext.userId || null,
              notes: `Received into ${destWh.code}${plan.destBin ? ` / ${plan.destBin.code}` : ''}`
            });
          }
        }

        if (plan.serials.length === 0) {
          await repo.insertTraceEvent(client, {
            organizationId: orgId,
            productId: plan.product.id,
            variantId: plan.tl.variant_id || null,
            lotId: plan.tl.lot_id || null,
            warehouseId: destWh.id,
            binId: plan.destBin?.id || null,
            eventType: 'TRANSFER_RECEIVE',
            quantityDelta: plan.conv.baseQuantity,
            uomId: plan.product.default_uom_id,
            inventoryTxId: receiveTx.id,
            transferId: trfRow.id,
            actorUserId: tenantContext.userId || null,
            notes: `Received into ${destWh.code}${plan.destBin ? ` / ${plan.destBin.code}` : ''}`
          });
        }
      }

      const refreshedLines = await repo.listTransferLines(client, orgId, trfRow.id);
      const allReceived = refreshedLines.every((l) =>
        toDecimal(l.received_qty).eq(toDecimal(l.dispatched_qty))
      );
      const nextStatus = allReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED';

      await repo.updateTransferState(client, {
        organizationId: orgId,
        transferId: trfRow.id,
        status: nextStatus,
        receivedBy: allReceived ? tenantContext.userId || null : null
      });

      const fresh = await repo.findTransferById(client, orgId, trfRow.id);
      const body = domain.serializeTransfer(fresh, refreshedLines);

      await emitWarehouseAuditAndOutbox(client, tenantContext, {
        action: 'WAREHOUSE_TRANSFER_RECEIVED',
        entityType: 'WAREHOUSE_TRANSFER',
        entityId: trfRow.id,
        summary: `Received warehouse transfer ${trfRow.transfer_number} (${nextStatus})`,
        newState: body,
        context
      });
      return body;
    })
  );
}

async function listWarehouseTransfers({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_VIEW,
    tenantCache
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listTransfers(client, tenantContext.organizationId, {
      warehouseId: query.warehouseId || undefined
    });
    return { items: rows.map((row) => domain.serializeTransfer(row)) };
  });
}

async function getWarehouseTransferById({ pool, tenantContext, tenantCache = null, transferId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const row = await repo.findTransferById(client, orgId, transferId);
    if (!row) throw new NotFoundError('Warehouse transfer was not found.');

    const srcWh = await repo.findWarehouseById(client, orgId, row.source_warehouse_id);
    await assertWarehousePermitted({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouse: srcWh,
      permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_VIEW,
      capability: 'can_view'
    });

    const lines = await repo.listTransferLines(client, orgId, transferId);
    return domain.serializeTransfer(row, lines);
  });
}

async function listTasks({ pool, tenantContext, tenantCache = null, warehouseId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_VIEW,
      capability: 'can_view'
    });
    const rows = await repo.listTasks(client, tenantContext.organizationId, warehouseId);
    return { items: rows.map(domain.serializeTask) };
  });
}

async function reconcileWarehouseBins({ pool, tenantContext, tenantCache = null, warehouseId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const warehouse = await assertWarehouseExistsAndAuthorized({
      pool,
      client,
      tenantContext,
      tenantCache,
      warehouseId,
      permissionCode: PERMISSIONS.WAREHOUSE_CATALOG_VIEW,
      capability: 'can_view'
    });
    const { invAggs, binAggs } = await repo.computeWarehouseBinReconciliation(
      client,
      tenantContext.organizationId,
      warehouse.id,
      warehouse.location_id
    );
    const binMap = new Map(
      binAggs.map((b) => [`${b.product_id}|${b.variant_key}`, b.bin_assigned])
    );

    const items = invAggs.map((inv) => {
      const k = `${inv.product_id}|${inv.variant_key}`;
      const binAssigned = binMap.get(k) || '0.0000';
      const unassignedQty = formatQuantity(
        toDecimal(inv.warehouse_on_hand).minus(toDecimal(binAssigned))
      );
      return {
        productId: inv.product_id,
        sku: inv.sku,
        productName: inv.product_name,
        warehouseOnHandQty: inv.warehouse_on_hand,
        assignedInBinsQty: binAssigned,
        unassignedPutawayQty: unassignedQty,
        status: toDecimal(unassignedQty).eq(0) ? 'BALANCED' : 'PENDING_PUTAWAY'
      };
    });
    return {
      warehouseId: warehouse.id,
      warehouseCode: warehouse.code,
      items
    };
  });
}

async function upsertLot({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.WAREHOUSE_TRACEABILITY_MANAGE,
    tenantCache
  });
  domain.assertDatesValidForLot(payload.manufactureDate, payload.expiryDate);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const lot = await repo.upsertLot(client, {
      organizationId: tenantContext.organizationId,
      productId: payload.productId,
      variantId: payload.variantId || null,
      batchNumber: payload.batchNumber,
      manufactureDate: payload.manufactureDate || null,
      expiryDate: payload.expiryDate || null,
      supplierId: payload.supplierId || null,
      qcStatus: payload.qcStatus,
      qcNotes: payload.qcNotes || null,
      actorUserId: tenantContext.userId || null
    });
    const hydrated = await repo.findLotById(client, tenantContext.organizationId, lot.id);
    const body = domain.serializeLot(hydrated);

    await emitWarehouseAuditAndOutbox(client, tenantContext, {
      action: 'WAREHOUSE_LOT_UPSERTED',
      entityType: 'WAREHOUSE_LOT',
      entityId: lot.id,
      summary: `Registered lot/batch "${body.batchNumber}" (${body.qcStatus})`,
      newState: body,
      context
    });
    return body;
  });
}

async function updateLotQcStatusInTx(client, tenantContext, { lotId, payload, context = {} }) {
  const existing = await repo.findLotById(client, tenantContext.organizationId, lotId);
  if (!existing) throw new NotFoundError('Lot/Batch record was not found.');

  await repo.updateLotQcStatus(client, {
    organizationId: tenantContext.organizationId,
    lotId,
    qcStatus: payload.qcStatus,
    qcNotes: payload.qcNotes,
    actorUserId: tenantContext.userId || null
  });

  await repo.insertTraceEvent(client, {
    organizationId: tenantContext.organizationId,
    productId: existing.product_id,
    variantId: existing.variant_id || null,
    lotId,
    eventType: `LOT_QC_${payload.qcStatus}`,
    actorUserId: tenantContext.userId || null,
    notes: payload.qcNotes || `QC status updated from ${existing.qc_status} to ${payload.qcStatus}`
  });

  const hydrated = await repo.findLotById(client, tenantContext.organizationId, lotId);
  const body = domain.serializeLot(hydrated);

  await emitWarehouseAuditAndOutbox(client, tenantContext, {
    action: 'WAREHOUSE_LOT_QC_UPDATED',
    entityType: 'WAREHOUSE_LOT',
    entityId: lotId,
    summary: `Updated lot "${existing.batch_number}" QC status -> ${payload.qcStatus}`,
    previousState: domain.serializeLot(existing),
    newState: body,
    context
  });
  return body;
}

async function updateLotQcStatus({
  pool,
  tenantContext,
  tenantCache = null,
  lotId,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.WAREHOUSE_TRACEABILITY_MANAGE,
    tenantCache
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    updateLotQcStatusInTx(client, tenantContext, { lotId, payload, context })
  );
}

async function getTraceabilityOverview({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.WAREHOUSE_TRACEABILITY_VIEW,
    tenantCache
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const lots = await repo.listLots(client, orgId, query);
    const serials = await repo.listSerials(client, orgId, query);
    const events = await repo.listTraceEvents(client, orgId, query);
    return {
      lots: lots.map(domain.serializeLot),
      serials: serials.map(domain.serializeSerial),
      events: events.map(domain.serializeTraceEvent)
    };
  });
}

module.exports = {
  createWarehouse,
  listWarehouses,
  getWarehouseById,
  updateWarehouse,
  createBin,
  listBins,
  updateBin,
  upsertAccessGrant,
  revokeAccessGrant,
  receiveIntoWarehouse,
  receiveIntoWarehouseInTx,
  executeBinOperation,
  pickAndIssueFromWarehouse,
  pickAndIssueFromWarehouseInTx,
  suggestPickAllocation,
  createWarehouseTransfer,
  decideWarehouseTransfer,
  dispatchWarehouseTransfer,
  receiveWarehouseTransfer,
  listWarehouseTransfers,
  getWarehouseTransferById,
  listTasks,
  reconcileWarehouseBins,
  upsertLot,
  updateLotQcStatus,
  updateLotQcStatusInTx,
  getTraceabilityOverview
};
