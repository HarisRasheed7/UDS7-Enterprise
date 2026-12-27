'use strict';

const { PERMISSIONS, formatMoney, formatQuantity, toDecimal } = require('@platform/shared');
const { executeWithDeadlockRetry, withTenantTransaction } = require('../../../database');
const { accountingService } = require('../../accounting');
const { bomService } = require('../../bom');
const { inventoryService } = require('../../inventory');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeMfg,
  emitMfgAudit,
  runWithMfgIdempotency
} = require('./mfgSupport');

async function createProductionOrderInTx(
  client,
  tenantContext,
  payload,
  { mrpSuggestionId = null, context = {} } = {}
) {
  const orgId = tenantContext.organizationId;
  const product = await repo.findProductById(client, orgId, payload.productId);
  if (!product || product.status !== 'ACTIVE') {
    throw new NotFoundError('Active target finished product not found.');
  }
  const uomId = payload.uomId || product.default_uom_id;
  const srcLoc = await repo.findLocationById(client, orgId, payload.sourceLocationId);
  if (!srcLoc || srcLoc.status !== 'ACTIVE') {
    throw new NotFoundError('Active source raw material location not found.');
  }
  const destLoc = await repo.findLocationById(client, orgId, payload.destinationLocationId);
  if (!destLoc || destLoc.status !== 'ACTIVE') {
    throw new NotFoundError('Active destination finished goods location not found.');
  }

  let routing = null;
  if (payload.routingId) {
    routing = await repo.findRoutingById(client, orgId, payload.routingId);
    if (!routing) throw new NotFoundError('Manufacturing routing not found.');
    if (routing.productId !== product.id) {
      throw new BusinessRuleError('Selected routing does not belong to target product.');
    }
  } else {
    const prodRoutings = await repo.listRoutings(client, orgId, { productId: product.id });
    routing = prodRoutings.find((r) => r.status === 'ACTIVE' && r.isDefault) || null;
  }

  let bomHeaderId = payload.bomHeaderId || null;
  let bomRevisionId = payload.bomRevisionId || null;
  let bomRevisionSnapshot = null;
  let rawMaterials = Array.isArray(payload.materials) ? payload.materials : [];

  if (bomRevisionId || bomHeaderId) {
    const explosion = await bomService.explodeRevisionInTx(client, tenantContext, {
      revisionId: bomRevisionId,
      bomHeaderId,
      targetQuantity: payload.plannedQty,
      effectiveDate: payload.plannedStartDate || new Date().toISOString().slice(0, 10),
      locationId: srcLoc.id
    });
    if (explosion.productId !== product.id) {
      throw new BusinessRuleError('Selected BOM revision does not belong to target product.');
    }
    bomHeaderId = explosion.bomHeaderId;
    bomRevisionId = explosion.bomRevisionId;
    bomRevisionSnapshot = {
      bomCode: explosion.bomCode,
      revisionCode: explosion.revisionCode,
      effectiveDate: explosion.effectiveDate,
      estimatedTotalCost: explosion.estimatedTotalCost,
      components: explosion.consolidatedComponents
    };
    if (rawMaterials.length === 0) {
      rawMaterials = explosion.consolidatedComponents.map((c) => ({
        componentProductId: c.componentProductId,
        uomId: c.uomId,
        plannedQty: c.requiredQty,
        notes: `Exploded from BOM ${explosion.bomCode}/${explosion.revisionCode}`
      }));
    }
  }

  if (rawMaterials.length === 0) {
    throw new BusinessRuleError(
      'Production order requires at least one material line or a valid BOM revision.'
    );
  }

  const balances = await repo.findBalancesForProductsInLocation(
    client,
    orgId,
    srcLoc.id,
    rawMaterials.map((m) => m.componentProductId)
  );

  const preparedLines = [];
  let estMatCostDec = toDecimal('0');
  for (let i = 0; i < rawMaterials.length; i += 1) {
    const input = rawMaterials[i];
    const comp = await repo.findProductById(client, orgId, input.componentProductId);
    if (!comp || comp.status !== 'ACTIVE') {
      throw new NotFoundError(
        `Component product ${input.componentProductId} not found or inactive.`
      );
    }
    const compUomId = input.uomId || comp.default_uom_id;
    const bal = balances.get(comp.id);
    const unitCost =
      bal && toDecimal(bal.valuationCost).gt(0)
        ? formatMoney(bal.valuationCost)
        : formatMoney(comp.standard_cost || '0');
    const totalCostDec = toDecimal(input.plannedQty).times(toDecimal(unitCost));
    estMatCostDec = estMatCostDec.plus(totalCostDec);

    preparedLines.push({
      lineNumber: i + 1,
      componentProductId: comp.id,
      uomId: compUomId,
      plannedQty: formatQuantity(input.plannedQty),
      unitCost,
      totalCost: formatMoney(totalCostDec),
      status: 'PLANNED',
      notes: input.notes || null
    });
  }

  const moNumber = await repo.allocateMfgSequence(client, orgId, 'PRODUCTION_ORDER', 'MO');
  const control = await repo.getControlSettings(client, orgId);
  const initialStatus = payload.submitImmediately
    ? control && !control.requireApprovalBeforeRelease
      ? 'DRAFT'
      : 'PENDING_APPROVAL'
    : 'DRAFT';

  const orderId = await repo.insertProductionOrder(client, orgId, {
    companyId: payload.companyId || srcLoc.company_id || null,
    branchId: payload.branchId || srcLoc.branch_id || null,
    moNumber,
    productId: product.id,
    routingId: routing?.id || null,
    bomHeaderId,
    bomRevisionId,
    bomRevisionSnapshot,
    sourceWarehouseId: payload.sourceWarehouseId || null,
    sourceLocationId: srcLoc.id,
    destinationWarehouseId: payload.destinationWarehouseId || null,
    destinationLocationId: destLoc.id,
    uomId,
    plannedQty: formatQuantity(payload.plannedQty),
    priority: payload.priority || 'NORMAL',
    plannedStartDate: payload.plannedStartDate || null,
    plannedEndDate: payload.plannedEndDate || null,
    status: initialStatus,
    currencyCode: payload.currencyCode || control?.defaultCurrency || 'PKR',
    estimatedMaterialCost: formatMoney(estMatCostDec),
    mrpSuggestionId,
    notes: payload.notes || null,
    createdBy: tenantContext.userId || null
  });

  for (const ml of preparedLines) {
    await repo.insertOrderMaterialLine(client, orgId, orderId, ml);
  }

  if (routing && Array.isArray(routing.operations)) {
    for (const op of routing.operations) {
      const plannedRun = formatQuantity(
        toDecimal(op.runMinutesPerUnit || '0').times(toDecimal(payload.plannedQty))
      );
      await repo.insertOrderOperation(client, orgId, orderId, {
        operationSeq: op.operationSeq,
        operationName: op.operationName,
        workCenterId: op.workCenterId,
        plannedSetupMinutes: op.setupMinutes || 0,
        plannedRunMinutes: plannedRun,
        hourlyRate: op.hourlyRate || '0.0000'
      });
    }
  }

  const created = await repo.findProductionOrderById(client, orgId, orderId);
  await emitMfgAudit(client, tenantContext, {
    action: 'MFG_ORDER_CREATED',
    entityType: 'mfg_production_order',
    auditEntityType: 'PRODUCTION_ORDER',
    entityId: created.id,
    documentNumber: created.moNumber,
    summary: `Created manufacturing order ${created.moNumber} for ${created.plannedQty} x ${product.sku}`,
    outboxEventType: 'mfg.order.created',
    outboxPayload: { productionOrderId: created.id, moNumber: created.moNumber },
    context
  });

  return created;
}

async function listProductionOrders({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MANUFACTURING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listProductionOrders(client, tenantContext.organizationId, filters)
  );
}

async function getProductionOrderById({ pool, tenantContext, tenantCache = null, orderId }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MANUFACTURING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const order = await repo.findProductionOrderById(client, tenantContext.organizationId, orderId);
    if (!order) throw new NotFoundError('Manufacturing order not found.');
    return order;
  });
}

async function createProductionOrder({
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
    permissionCode: PERMISSIONS.MFG_ORDER_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const out = await runWithMfgIdempotency(client, tenantContext, {
      operationScope: 'MFG_ORDER_CREATE',
      idempotencyKey: payload.idempotencyKey,
      requestPayload: payload,
      responseStatus: 201,
      execute: () => createProductionOrderInTx(client, tenantContext, payload, { context })
    });
    return out.data;
  });
}

async function submitProductionOrder({
  pool,
  tenantContext,
  tenantCache = null,
  orderId,
  payload = {},
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_ORDER_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const order = await repo.findProductionOrderById(client, orgId, orderId, { forUpdate: true });
    if (!order) throw new NotFoundError('Manufacturing order not found.');
    assertVersion(order.version, payload.expectedVersion, 'manufacturing order');
    domain.assertValidMfgTransition(order.status, 'PENDING_APPROVAL');

    await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
      status: 'PENDING_APPROVAL',
      submittedBy: tenantContext.userId || null,
      updatedBy: tenantContext.userId || null
    });

    const fresh = await repo.findProductionOrderById(client, orgId, order.id);
    await emitMfgAudit(client, tenantContext, {
      action: 'MFG_ORDER_SUBMITTED',
      entityType: 'mfg_production_order',
      auditEntityType: 'PRODUCTION_ORDER',
      entityId: fresh.id,
      documentNumber: fresh.moNumber,
      summary: `Submitted manufacturing order ${fresh.moNumber} for release approval`,
      context
    });
    return fresh;
  });
}

async function evaluateAndReserveMaterialsForOrderInTx(
  client,
  tenantContext,
  order,
  { reserveAvailable = true, context = {} } = {}
) {
  const orgId = tenantContext.organizationId;
  const activeProductIds = order.materials.map(
    (m) => m.substitutionProductId || m.componentProductId
  );
  const balances = await repo.findBalancesForProductsInLocation(
    client,
    orgId,
    order.sourceLocationId,
    activeProductIds
  );

  const evalResult = domain.evaluateMaterialAvailability({
    materialLines: order.materials,
    balancesByProduct: balances,
    reserveAvailable
  });

  for (const lineEval of evalResult.lines) {
    const existingLine = order.materials.find((m) => m.id === lineEval.materialLineId);
    let reservationId = existingLine.inventoryReservationId || null;
    let nextReserved = toDecimal(existingLine.reservedQty || '0');

    if (toDecimal(lineEval.qtyToReserve).gt(0)) {
      const resOut = await inventoryService.createReservationInTx(client, tenantContext, {
        payload: {
          locationId: order.sourceLocationId,
          productId: lineEval.activeProductId,
          uomId: lineEval.uomId,
          quantity: lineEval.qtyToReserve,
          referenceType: 'MANUFACTURING_ORDER',
          referenceId: order.id,
          referenceCode: order.moNumber,
          notes: `Reserved for Manufacturing Order ${order.moNumber}`
        },
        context
      });
      reservationId = resOut.reservationId || resOut.body?.id || reservationId;
      nextReserved = nextReserved.plus(toDecimal(lineEval.qtyToReserve));
    }

    await repo.updateMaterialLineReservation(client, orgId, existingLine.id, {
      reservedQty: formatQuantity(nextReserved),
      shortageQty: lineEval.shortageQty,
      inventoryReservationId: reservationId,
      unitCost: lineEval.unitCost,
      totalCost: formatMoney(
        toDecimal(existingLine.plannedQty).times(toDecimal(lineEval.unitCost))
      ),
      status: lineEval.status
    });
  }

  return evalResult;
}

async function decideProductionOrder({
  pool,
  tenantContext,
  tenantCache = null,
  orderId,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_ORDER_APPROVE
  });

  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const runDecision = async () => {
        const order = await repo.findProductionOrderById(client, orgId, orderId, {
          forUpdate: true
        });
        if (!order) throw new NotFoundError('Manufacturing order not found.');
        assertVersion(order.version, payload.expectedVersion, 'manufacturing order');

        if (payload.decision === 'REJECT') {
          if (order.status !== 'PENDING_APPROVAL') {
            throw new BusinessRuleError('Only PENDING_APPROVAL orders can be rejected.');
          }
          domain.assertOrderApproveSoD(order, tenantContext.userId);
          await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
            status: 'DRAFT',
            rejectionReason: payload.reason || 'Returned to draft by approver',
            updatedBy: tenantContext.userId || null
          });
          const rejected = await repo.findProductionOrderById(client, orgId, order.id);
          await emitMfgAudit(client, tenantContext, {
            action: 'MFG_ORDER_REJECTED',
            entityType: 'mfg_production_order',
            auditEntityType: 'PRODUCTION_ORDER',
            entityId: rejected.id,
            documentNumber: rejected.moNumber,
            summary: `Returned ${rejected.moNumber} to DRAFT: ${payload.reason || 'Rejected'}`,
            context
          });
          return rejected;
        }

        if (!['DRAFT', 'PENDING_APPROVAL'].includes(order.status)) {
          throw new BusinessRuleError(
            `Only DRAFT or PENDING_APPROVAL orders can be released (current: ${order.status}).`
          );
        }
        domain.assertOrderApproveSoD(order, tenantContext.userId);

        const control = await repo.getControlSettings(client, orgId);
        const autoReserve = control ? control.autoReserveOnRelease : true;
        const evalRes = await evaluateAndReserveMaterialsForOrderInTx(
          client,
          tenantContext,
          order,
          {
            reserveAvailable: autoReserve,
            context
          }
        );

        const nowIso = new Date().toISOString();
        await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
          status: 'RELEASED',
          approvedBy: tenantContext.userId || null,
          approvedAt: nowIso,
          releasedBy: tenantContext.userId || null,
          releasedAt: nowIso,
          updatedBy: tenantContext.userId || null
        });

        const released = await repo.findProductionOrderById(client, orgId, order.id);
        await emitMfgAudit(client, tenantContext, {
          action: 'MFG_ORDER_RELEASED',
          entityType: 'mfg_production_order',
          auditEntityType: 'PRODUCTION_ORDER',
          entityId: released.id,
          documentNumber: released.moNumber,
          summary: `Released ${released.moNumber} (shortage lines: ${evalRes.shortageCount})`,
          metadata: { shortageCount: evalRes.shortageCount },
          outboxEventType: 'mfg.order.released',
          outboxPayload: {
            productionOrderId: released.id,
            moNumber: released.moNumber,
            hasShortages: evalRes.hasShortages
          },
          context
        });
        return released;
      };

      if (payload.idempotencyKey) {
        const res = await runWithMfgIdempotency(client, tenantContext, {
          operationScope: 'MFG_ORDER_DECIDE',
          idempotencyKey: payload.idempotencyKey,
          requestPayload: { orderId, ...payload },
          execute: runDecision
        });
        return res.data;
      }
      return runDecision();
    })
  );
}

async function substituteMaterialLine({
  pool,
  tenantContext,
  tenantCache = null,
  orderId,
  materialLineId,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_ORDER_MANAGE
  });

  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const order = await repo.findProductionOrderById(client, orgId, orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Manufacturing order not found.');
      assertVersion(order.version, payload.expectedVersion, 'manufacturing order');
      if (!['DRAFT', 'PENDING_APPROVAL', 'RELEASED'].includes(order.status)) {
        throw new BusinessRuleError(
          `Material substitution is not permitted while order is ${order.status}.`
        );
      }

      const line = order.materials.find((m) => m.id === materialLineId);
      if (!line) throw new NotFoundError('Material line not found on manufacturing order.');
      if (toDecimal(line.issuedQty).gt(0)) {
        throw new BusinessRuleError(
          'Cannot substitute a material line that already has issued stock.'
        );
      }

      const subProd = await repo.findProductById(client, orgId, payload.substitutionProductId);
      if (!subProd || subProd.status !== 'ACTIVE') {
        throw new NotFoundError('Active substitute product not found.');
      }

      if (line.inventoryReservationId && toDecimal(line.reservedQty).gt(0)) {
        await inventoryService.releaseReservationInTx(client, tenantContext, {
          reservationId: line.inventoryReservationId,
          payload: { reason: `Material substitution: ${payload.reason}` },
          context
        });
        await repo.updateMaterialLineReservation(client, orgId, line.id, {
          reservedQty: '0.0000',
          shortageQty: line.plannedQty,
          inventoryReservationId: null,
          unitCost: line.unitCost,
          totalCost: line.totalCost,
          status: 'PLANNED'
        });
      }

      await repo.updateMaterialLineSubstitution(client, orgId, order.id, line.id, {
        substitutionProductId: subProd.id,
        reason: payload.reason
      });

      await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
        updatedBy: tenantContext.userId || null
      });

      if (order.status === 'RELEASED') {
        const refreshedBeforeReserve = await repo.findProductionOrderById(client, orgId, order.id);
        await evaluateAndReserveMaterialsForOrderInTx(
          client,
          tenantContext,
          {
            ...refreshedBeforeReserve,
            materials: refreshedBeforeReserve.materials.filter((m) => m.id === line.id)
          },
          { reserveAvailable: true, context }
        );
      }

      const updated = await repo.findProductionOrderById(client, orgId, order.id);
      await emitMfgAudit(client, tenantContext, {
        action: 'MFG_MATERIAL_SUBSTITUTED',
        entityType: 'mfg_production_order',
        auditEntityType: 'PRODUCTION_ORDER',
        entityId: updated.id,
        documentNumber: updated.moNumber,
        summary: `Substituted component line #${line.lineNumber} -> ${subProd.sku} (${payload.reason})`,
        context
      });
      return updated;
    })
  );
}

async function issueMaterials({
  pool,
  tenantContext,
  tenantCache = null,
  orderId,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_EXECUTION_POST
  });

  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;

      const executeIssue = async () => {
        const order = await repo.findProductionOrderById(client, orgId, orderId, {
          forUpdate: true
        });
        if (!order) throw new NotFoundError('Manufacturing order not found.');
        assertVersion(order.version, payload.expectedVersion, 'manufacturing order');
        if (!domain.MO_EXECUTABLE_STATUSES.has(order.status)) {
          throw new BusinessRuleError(
            `Materials can only be issued for RELEASED or IN_PROGRESS orders (current: ${order.status}).`
          );
        }

        const issueTxLines = [];
        const lineUpdatePlans = [];
        for (const reqLine of payload.lines) {
          const matLine = order.materials.find((m) => m.id === reqLine.materialLineId);
          if (!matLine) {
            throw new NotFoundError(`Material line ${reqLine.materialLineId} not found.`);
          }
          const activeProductId = matLine.substitutionProductId || matLine.componentProductId;
          const remainingPlanned = toDecimal(matLine.plannedQty).minus(
            toDecimal(matLine.issuedQty)
          );
          const reqQtyDec = toDecimal(reqLine.quantity);
          if (reqQtyDec.gt(remainingPlanned)) {
            throw new BusinessRuleError(
              `Issue quantity (${reqLine.quantity}) exceeds remaining planned quantity (${formatQuantity(remainingPlanned)}) on line #${matLine.lineNumber}.`
            );
          }

          const reservedRemaining = toDecimal(matLine.reservedQty || '0').minus(
            toDecimal(matLine.issuedQty || '0')
          );
          const reservedPart =
            matLine.inventoryReservationId && reservedRemaining.gt(0)
              ? reqQtyDec.lte(reservedRemaining)
                ? reqQtyDec
                : reservedRemaining
              : toDecimal('0');
          const unreservedPart = reqQtyDec.minus(reservedPart);

          if (reservedPart.gt(0)) {
            issueTxLines.push({
              productId: activeProductId,
              uomId: matLine.uomId,
              quantity: formatQuantity(reservedPart),
              reservationId: matLine.inventoryReservationId,
              batchNumber: reqLine.batchNumber || undefined,
              notes: `MO ${order.moNumber} line #${matLine.lineNumber} reserved issue`
            });
          }
          if (unreservedPart.gt(0)) {
            issueTxLines.push({
              productId: activeProductId,
              uomId: matLine.uomId,
              quantity: formatQuantity(unreservedPart),
              batchNumber: reqLine.batchNumber || undefined,
              notes: `MO ${order.moNumber} line #${matLine.lineNumber} unreserved issue`
            });
          }

          lineUpdatePlans.push({
            matLine,
            activeProductId,
            reqQtyDec
          });
        }

        const invTx = await inventoryService.postIssueInTx(client, tenantContext, {
          payload: {
            sourceLocationId: order.sourceLocationId,
            effectiveAt: payload.effectiveAt || new Date().toISOString(),
            referenceType: 'MANUFACTURING_ORDER',
            referenceId: order.id,
            referenceCode: order.moNumber,
            reasonCode: 'MFG_MATERIAL_ISSUE',
            notes: payload.notes || `Material issue for ${order.moNumber}`,
            lines: issueTxLines
          },
          context
        });

        const costByProduct = new Map();
        const qtyByProduct = new Map();
        let totalIssuedCostDec = toDecimal('0');
        for (const mov of invTx.body?.movements || []) {
          const absCost = toDecimal(mov.totalCostDelta || '0').abs();
          const absQty = toDecimal(mov.quantityDelta || '0').abs();
          totalIssuedCostDec = totalIssuedCostDec.plus(absCost);
          costByProduct.set(
            mov.productId,
            (costByProduct.get(mov.productId) || toDecimal('0')).plus(absCost)
          );
          qtyByProduct.set(
            mov.productId,
            (qtyByProduct.get(mov.productId) || toDecimal('0')).plus(absQty)
          );
        }

        for (const plan of lineUpdatePlans) {
          const mat = plan.matLine;
          const totalProdCost = costByProduct.get(plan.activeProductId) || toDecimal('0');
          const totalProdQty = qtyByProduct.get(plan.activeProductId) || toDecimal('1');
          const unitCost = totalProdQty.gt(0)
            ? formatMoney(totalProdCost.div(totalProdQty))
            : mat.unitCost;
          const nextIssuedDec = toDecimal(mat.issuedQty).plus(plan.reqQtyDec);
          const nextStatus = nextIssuedDec.gte(toDecimal(mat.plannedQty))
            ? 'ISSUED'
            : 'PARTIALLY_ISSUED';
          const addedCostDec = toDecimal(unitCost).times(plan.reqQtyDec);
          const prevCostDec = toDecimal(mat.unitCost).times(toDecimal(mat.issuedQty));

          await repo.updateMaterialLineIssued(client, orgId, mat.id, {
            issuedQty: formatQuantity(nextIssuedDec),
            consumedQty: formatQuantity(nextIssuedDec),
            unitCost,
            totalCost: formatMoney(prevCostDec.plus(addedCostDec)),
            status: nextStatus
          });
        }

        const control = await repo.getControlSettings(client, orgId);
        const totalIssuedCostStr = formatMoney(totalIssuedCostDec);
        const glLines = domain.buildMaterialIssueGlLines({
          order,
          controlSettings: control,
          issuedTotalCost: totalIssuedCostStr,
          memo: `Material Issue for ${order.moNumber}`
        });

        let glIssueJournalId = null;
        if (glLines.length > 0) {
          const journal = await accountingService.postAutomatedEntryInTx(
            client,
            tenantContext,
            {
              companyId: order.companyId || null,
              branchId: order.branchId || null,
              postingDate: payload.postingDate || new Date().toISOString().slice(0, 10),
              sourceModule: 'MANUFACTURING',
              sourceDocumentType: 'MFG_MATERIAL_ISSUE',
              sourceDocumentId: order.id,
              currencyCode: order.currencyCode,
              functionalCurrency: order.currencyCode,
              exchangeRate: '1.00000000',
              memo: `Material Issue to WIP (${order.moNumber})`,
              lines: glLines,
              idempotencyKey: `mfg-issue-${order.id}-${invTx.transactionId || Date.now()}`
            },
            context
          );
          glIssueJournalId = journal.id;
        }

        await repo.incrementOrderFinancials(client, orgId, order.id, {
          addedMaterialCost: totalIssuedCostStr,
          glIssueJournalId,
          updatedBy: tenantContext.userId || null
        });

        if (order.status === 'RELEASED') {
          await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
            status: 'IN_PROGRESS',
            actualStartAt: order.actualStartAt || new Date().toISOString(),
            updatedBy: tenantContext.userId || null
          });
        }

        const fresh = await repo.findProductionOrderById(client, orgId, order.id);
        await emitMfgAudit(client, tenantContext, {
          action: 'MFG_MATERIALS_ISSUED',
          entityType: 'mfg_production_order',
          auditEntityType: 'PRODUCTION_ORDER',
          entityId: fresh.id,
          documentNumber: fresh.moNumber,
          summary: `Issued materials (PKR ${totalIssuedCostStr}) via Inventory Tx ${invTx.body?.transactionNumber}`,
          metadata: {
            inventoryTransactionId: invTx.transactionId,
            glIssueJournalId
          },
          outboxEventType: 'mfg.materials.issued',
          outboxPayload: {
            productionOrderId: fresh.id,
            inventoryTransactionId: invTx.transactionId
          },
          context
        });
        return fresh;
      };

      if (payload.idempotencyKey) {
        const res = await runWithMfgIdempotency(client, tenantContext, {
          operationScope: 'MFG_ISSUE_MATERIALS',
          idempotencyKey: payload.idempotencyKey,
          requestPayload: { orderId, ...payload },
          execute: executeIssue
        });
        return res.data;
      }
      return executeIssue();
    })
  );
}

async function completeOperation({
  pool,
  tenantContext,
  tenantCache = null,
  orderId,
  operationId,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_EXECUTION_POST
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const order = await repo.findProductionOrderById(client, orgId, orderId, { forUpdate: true });
    if (!order) throw new NotFoundError('Manufacturing order not found.');
    assertVersion(order.version, payload.expectedVersion, 'manufacturing order');
    if (!domain.MO_EXECUTABLE_STATUSES.has(order.status)) {
      throw new BusinessRuleError(
        'Operations can only be completed on RELEASED or IN_PROGRESS orders.'
      );
    }
    const op = order.operations.find((o) => o.id === operationId);
    if (!op) throw new NotFoundError('Operation not found on manufacturing order.');

    const overheadCost = domain.calculateOperationOverheadCost({
      actualMinutes: payload.actualMinutes,
      hourlyRate: op.hourlyRate
    });
    const prevOverhead = toDecimal(op.absorbedOverheadCost || '0');
    const newOverheadDec = toDecimal(overheadCost);
    const deltaOverhead = formatMoney(newOverheadDec);

    await repo.updateOrderOperationCompleted(client, orgId, op.id, {
      actualMinutes: formatQuantity(
        toDecimal(op.actualMinutes).plus(toDecimal(payload.actualMinutes))
      ),
      processedQty: formatQuantity(
        toDecimal(op.processedQty).plus(toDecimal(payload.processedQty || '0'))
      ),
      scrapQty: formatQuantity(toDecimal(op.scrapQty).plus(toDecimal(payload.scrapQty || '0'))),
      absorbedOverheadCost: formatMoney(prevOverhead.plus(newOverheadDec)),
      status: 'COMPLETED',
      completedBy: tenantContext.userId || null,
      notes: payload.notes || null
    });

    await repo.incrementOrderFinancials(client, orgId, order.id, {
      addedOverheadCost: deltaOverhead,
      updatedBy: tenantContext.userId || null
    });

    if (order.status === 'RELEASED') {
      await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
        status: 'IN_PROGRESS',
        actualStartAt: order.actualStartAt || new Date().toISOString(),
        updatedBy: tenantContext.userId || null
      });
    }

    const fresh = await repo.findProductionOrderById(client, orgId, order.id);
    await emitMfgAudit(client, tenantContext, {
      action: 'MFG_OPERATION_COMPLETED',
      entityType: 'mfg_production_order',
      auditEntityType: 'PRODUCTION_ORDER',
      entityId: fresh.id,
      documentNumber: fresh.moNumber,
      summary: `Completed operation #${op.operationSeq} (${op.operationName}) absorbing overhead PKR ${deltaOverhead}`,
      context
    });
    return fresh;
  });
}

async function createReworkRequest({
  pool,
  tenantContext,
  tenantCache = null,
  orderId,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_EXECUTION_POST
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const order = await repo.findProductionOrderById(client, orgId, orderId, { forUpdate: true });
    if (!order) throw new NotFoundError('Manufacturing order not found.');
    assertVersion(order.version, payload.expectedVersion, 'manufacturing order');
    if (domain.MO_TERMINAL_STATUSES.has(order.status) || order.status === 'DRAFT') {
      throw new BusinessRuleError(`Cannot create rework request for ${order.status} order.`);
    }

    if (payload.operationId) {
      const op = order.operations.find((o) => o.id === payload.operationId);
      if (!op) throw new NotFoundError('Operation not found on manufacturing order.');
      await repo.updateOrderOperationCompleted(client, orgId, op.id, {
        actualMinutes: op.actualMinutes,
        processedQty: op.processedQty,
        scrapQty: op.scrapQty,
        absorbedOverheadCost: formatMoney(
          toDecimal(op.absorbedOverheadCost).plus(toDecimal(payload.addedOverheadCost || '0'))
        ),
        status: 'REWORK_REQUIRED',
        completedBy: tenantContext.userId || null,
        notes: `Rework requested: ${payload.reason}`
      });
    }

    const reworkNumber = await repo.allocateMfgSequence(client, orgId, 'REWORK', 'RWK');
    const createdRework = await repo.insertReworkRequest(client, orgId, {
      productionOrderId: order.id,
      operationId: payload.operationId || null,
      reworkNumber,
      reworkQty: formatQuantity(payload.reworkQty),
      addedOverheadCost: formatMoney(payload.addedOverheadCost || '0'),
      reason: payload.reason,
      requestedBy: tenantContext.userId || null
    });

    if (toDecimal(payload.addedOverheadCost || '0').gt(0)) {
      await repo.incrementOrderFinancials(client, orgId, order.id, {
        addedOverheadCost: formatMoney(payload.addedOverheadCost),
        updatedBy: tenantContext.userId || null
      });
    } else {
      await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
        updatedBy: tenantContext.userId || null
      });
    }

    const fresh = await repo.findProductionOrderById(client, orgId, order.id);
    await emitMfgAudit(client, tenantContext, {
      action: 'MFG_REWORK_REQUESTED',
      entityType: 'mfg_order_rework_request',
      auditEntityType: 'REWORK',
      entityId: createdRework.id,
      documentNumber: createdRework.reworkNumber,
      summary: `Opened rework ${createdRework.reworkNumber} on ${fresh.moNumber} for qty ${createdRework.reworkQty}`,
      context
    });
    return fresh;
  });
}

async function recordProductionOutput({
  pool,
  tenantContext,
  tenantCache = null,
  orderId,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_EXECUTION_POST
  });

  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;

      const executeOutput = async () => {
        const order = await repo.findProductionOrderById(client, orgId, orderId, {
          forUpdate: true
        });
        if (!order) throw new NotFoundError('Manufacturing order not found.');
        assertVersion(order.version, payload.expectedVersion, 'manufacturing order');
        if (!domain.MO_EXECUTABLE_STATUSES.has(order.status) && order.status !== 'COMPLETED') {
          throw new BusinessRuleError(
            `Outputs cannot be recorded when order status is ${order.status}.`
          );
        }

        const priorOutputsCost = (order.outputs || [])
          .reduce((acc, o) => acc.plus(toDecimal(o.totalCost)), toDecimal('0'))
          .toFixed(4);
        const val = domain.calculateOutputValuation({
          order,
          outputQuantity: payload.quantity,
          wastageQuantity: payload.wastageQty || '0.0000',
          priorOutputsCost,
          priorScrapCost: order.scrapCost
        });

        const targetProductId = payload.productId || order.productId;
        const targetProduct = await repo.findProductById(client, orgId, targetProductId);
        if (!targetProduct) throw new NotFoundError('Output product not found.');
        const destLocationId = payload.destinationLocationId || order.destinationLocationId;
        const targetUomId = payload.uomId || order.uomId;
        const receiptUnitCost = toDecimal(val.finishedGoodsUnitCost).gt(0)
          ? val.finishedGoodsUnitCost
          : formatMoney(targetProduct.standard_cost || '0');

        let inventoryTransactionId = null;
        if (payload.outputType !== 'SCRAP') {
          const invRx = await inventoryService.postReceiptInTx(client, tenantContext, {
            payload: {
              destinationLocationId: destLocationId,
              effectiveAt: payload.effectiveAt || new Date().toISOString(),
              referenceType: 'MANUFACTURING_ORDER',
              referenceId: order.id,
              referenceCode: order.moNumber,
              reasonCode:
                payload.outputType === 'BY_PRODUCT'
                  ? 'MFG_BY_PRODUCT_RECEIPT'
                  : 'MFG_FINISHED_GOODS_RECEIPT',
              notes: payload.notes || `Production output receipt for ${order.moNumber}`,
              lines: [
                {
                  productId: targetProduct.id,
                  uomId: targetUomId,
                  quantity: payload.quantity,
                  unitCost: receiptUnitCost
                }
              ]
            },
            context
          });
          inventoryTransactionId = invRx.transactionId;
        }

        const outputNumber = await repo.allocateMfgSequence(client, orgId, 'OUTPUT', 'MFO');
        await repo.insertOrderOutput(client, orgId, {
          productionOrderId: order.id,
          outputNumber,
          outputType: payload.outputType,
          productId: targetProduct.id,
          uomId: targetUomId,
          destinationLocationId: destLocationId,
          quantity: formatQuantity(payload.quantity),
          wastageQty: formatQuantity(payload.wastageQty || '0'),
          unitCost: receiptUnitCost,
          totalCost: val.finishedGoodsTotalCost,
          inventoryTransactionId,
          notes: payload.notes || null,
          postedBy: tenantContext.userId || null
        });

        const control = await repo.getControlSettings(client, orgId);
        const totalOutDec = toDecimal(order.completedQty).plus(toDecimal(payload.quantity));
        const willComplete =
          payload.outputType === 'FINISHED_GOOD' && totalOutDec.gte(toDecimal(order.plannedQty));
        const overheadAbsorbedTotal =
          willComplete || payload.closeOrder ? order.actualOverheadCost : '0.0000';

        const glLines = domain.buildCompletionGlLines({
          order,
          controlSettings: control,
          finishedGoodsTotalCost: val.finishedGoodsTotalCost,
          scrapCost: val.scrapCost,
          overheadAbsorbed: overheadAbsorbedTotal,
          memo: `Production Completion ${order.moNumber}`
        });

        let glCompletionJournalId = null;
        if (glLines.length > 0) {
          const journal = await accountingService.postAutomatedEntryInTx(
            client,
            tenantContext,
            {
              companyId: order.companyId || null,
              branchId: order.branchId || null,
              postingDate: payload.postingDate || new Date().toISOString().slice(0, 10),
              sourceModule: 'MANUFACTURING',
              sourceDocumentType: 'MFG_COMPLETION',
              sourceDocumentId: order.id,
              currencyCode: order.currencyCode,
              functionalCurrency: order.currencyCode,
              exchangeRate: '1.00000000',
              memo: `Production Completion (${order.moNumber})`,
              lines: glLines,
              idempotencyKey: `mfg-complete-${order.id}-${outputNumber}`
            },
            context
          );
          glCompletionJournalId = journal.id;
        }

        await repo.incrementOrderFinancials(client, orgId, order.id, {
          addedScrapCost: val.scrapCost,
          addedCompletedQty:
            payload.outputType === 'FINISHED_GOOD' ? formatQuantity(payload.quantity) : '0.0000',
          addedScrapQty: formatQuantity(payload.wastageQty || '0'),
          glCompletionJournalId,
          updatedBy: tenantContext.userId || null
        });

        const nextStatus = payload.closeOrder
          ? 'CLOSED'
          : willComplete
            ? 'COMPLETED'
            : 'IN_PROGRESS';
        const nowIso = new Date().toISOString();
        await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
          status: nextStatus,
          actualCompletedAt: willComplete || payload.closeOrder ? nowIso : null,
          closedBy: payload.closeOrder ? tenantContext.userId || null : null,
          closedAt: payload.closeOrder ? nowIso : null,
          updatedBy: tenantContext.userId || null
        });

        const fresh = await repo.findProductionOrderById(client, orgId, order.id);
        await emitMfgAudit(client, tenantContext, {
          action: 'MFG_OUTPUT_POSTED',
          entityType: 'mfg_production_order',
          auditEntityType: 'PRODUCTION_ORDER',
          entityId: fresh.id,
          documentNumber: fresh.moNumber,
          summary: `Recorded ${payload.outputType} output ${outputNumber} (${payload.quantity}) -> status ${fresh.status}`,
          metadata: { outputNumber, inventoryTransactionId, glCompletionJournalId },
          outboxEventType: 'mfg.output.posted',
          outboxPayload: { productionOrderId: fresh.id, outputNumber, status: fresh.status },
          context
        });
        return fresh;
      };

      if (payload.idempotencyKey) {
        const res = await runWithMfgIdempotency(client, tenantContext, {
          operationScope: 'MFG_RECORD_OUTPUT',
          idempotencyKey: payload.idempotencyKey,
          requestPayload: { orderId, ...payload },
          execute: executeOutput
        });
        return res.data;
      }
      return executeOutput();
    })
  );
}

async function cancelProductionOrder({
  pool,
  tenantContext,
  tenantCache = null,
  orderId,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_ORDER_APPROVE
  });

  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const order = await repo.findProductionOrderById(client, orgId, orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Manufacturing order not found.');
      assertVersion(order.version, payload.expectedVersion, 'manufacturing order');
      if (['COMPLETED', 'CLOSED', 'CANCELLED'].includes(order.status)) {
        throw new BusinessRuleError(`Cannot cancel manufacturing order in status ${order.status}.`);
      }

      const returnedLines = [];
      let returnedTotalCostDec = toDecimal('0');

      for (const line of order.materials) {
        const activeProductId = line.substitutionProductId || line.componentProductId;
        const openReserved = toDecimal(line.reservedQty).minus(toDecimal(line.issuedQty));
        if (line.inventoryReservationId && openReserved.gt(0)) {
          await inventoryService.releaseReservationInTx(client, tenantContext, {
            reservationId: line.inventoryReservationId,
            payload: {
              quantity: formatQuantity(openReserved),
              uomId: line.uomId,
              reason: `Cancelled Manufacturing Order ${order.moNumber}: ${payload.reason}`
            },
            context
          });
        }

        const unreturnedIssued = toDecimal(line.issuedQty).minus(toDecimal(line.returnedQty));
        if (payload.returnIssuedMaterials && unreturnedIssued.gt(0)) {
          const retQtyStr = formatQuantity(unreturnedIssued);
          returnedLines.push({
            productId: activeProductId,
            uomId: line.uomId,
            quantity: retQtyStr,
            unitCost: line.unitCost
          });
          returnedTotalCostDec = returnedTotalCostDec.plus(
            unreturnedIssued.times(toDecimal(line.unitCost))
          );
          await repo.updateMaterialLineIssued(client, orgId, line.id, {
            issuedQty: line.issuedQty,
            consumedQty: '0.0000',
            returnedQty: formatQuantity(toDecimal(line.returnedQty).plus(unreturnedIssued)),
            unitCost: line.unitCost,
            totalCost: '0.0000',
            status: 'RETURNED'
          });
        } else {
          await repo.updateMaterialLineReservation(client, orgId, line.id, {
            reservedQty: '0.0000',
            shortageQty: '0.0000',
            inventoryReservationId: null,
            unitCost: line.unitCost,
            totalCost: line.totalCost,
            status: line.status
          });
        }
      }

      if (returnedLines.length > 0) {
        await inventoryService.postReceiptInTx(client, tenantContext, {
          payload: {
            destinationLocationId: order.sourceLocationId,
            effectiveAt: new Date().toISOString(),
            referenceType: 'MANUFACTURING_ORDER',
            referenceId: order.id,
            referenceCode: order.moNumber,
            reasonCode: 'MFG_MATERIAL_RETURN',
            notes: `Returned unused materials from cancelled ${order.moNumber}`,
            lines: returnedLines
          },
          context
        });

        const control = await repo.getControlSettings(client, orgId);
        const glLines = domain.buildMaterialReturnGlLines({
          order,
          controlSettings: control,
          returnedTotalCost: formatMoney(returnedTotalCostDec),
          memo: `Material Return on Cancelled MO (${order.moNumber})`
        });
        if (glLines.length > 0) {
          await accountingService.postAutomatedEntryInTx(
            client,
            tenantContext,
            {
              companyId: order.companyId || null,
              branchId: order.branchId || null,
              postingDate: new Date().toISOString().slice(0, 10),
              sourceModule: 'MANUFACTURING',
              sourceDocumentType: 'MFG_MATERIAL_RETURN',
              sourceDocumentId: order.id,
              currencyCode: order.currencyCode,
              functionalCurrency: order.currencyCode,
              exchangeRate: '1.00000000',
              memo: `Material Return on Cancelled MO (${order.moNumber})`,
              lines: glLines,
              idempotencyKey: `mfg-cancel-ret-${order.id}`
            },
            context
          );
        }
      }

      await repo.updateOrderStatusAndMeta(client, orgId, order.id, {
        status: 'CANCELLED',
        cancellationReason: payload.reason,
        cancelledBy: tenantContext.userId || null,
        cancelledAt: new Date().toISOString(),
        updatedBy: tenantContext.userId || null
      });

      const fresh = await repo.findProductionOrderById(client, orgId, order.id);
      await emitMfgAudit(client, tenantContext, {
        action: 'MFG_ORDER_CANCELLED',
        entityType: 'mfg_production_order',
        auditEntityType: 'PRODUCTION_ORDER',
        entityId: fresh.id,
        documentNumber: fresh.moNumber,
        summary: `Cancelled ${fresh.moNumber} (${payload.reason})`,
        outboxEventType: 'mfg.order.cancelled',
        outboxPayload: { productionOrderId: fresh.id, moNumber: fresh.moNumber },
        context
      });
      return fresh;
    })
  );
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MANUFACTURING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAuditEvents(client, tenantContext.organizationId, filters)
  );
}

module.exports = {
  createProductionOrderInTx,
  listProductionOrders,
  getProductionOrderById,
  createProductionOrder,
  submitProductionOrder,
  decideProductionOrder,
  substituteMaterialLine,
  issueMaterials,
  completeOperation,
  createReworkRequest,
  recordProductionOutput,
  cancelProductionOrder,
  listAuditEvents
};
