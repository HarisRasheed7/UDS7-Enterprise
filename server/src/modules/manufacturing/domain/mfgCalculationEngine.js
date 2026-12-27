'use strict';

const { formatMoney, formatQuantity, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ConflictError, ForbiddenError } = require('../../../utils/errors');

const MO_TERMINAL_STATUSES = new Set(['CLOSED', 'CANCELLED']);
const MO_EXECUTABLE_STATUSES = new Set(['RELEASED', 'IN_PROGRESS']);

function assertValidMfgTransition(currentStatus, targetStatus) {
  const allowed = {
    DRAFT: ['PENDING_APPROVAL', 'RELEASED', 'CANCELLED'],
    PENDING_APPROVAL: ['RELEASED', 'DRAFT', 'CANCELLED'],
    RELEASED: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
    IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
    COMPLETED: ['CLOSED'],
    CLOSED: [],
    CANCELLED: []
  };
  const validTargets = allowed[currentStatus] || [];
  if (!validTargets.includes(targetStatus)) {
    throw new BusinessRuleError(
      `Invalid manufacturing order transition from ${currentStatus} to ${targetStatus}.`
    );
  }
}

function assertOrderApproveSoD(order, actorUserId) {
  if (!actorUserId) return;
  if (order.createdBy && order.createdBy === actorUserId) {
    throw new ForbiddenError(
      `Maker-Checker SoD violation: creator of ${order.moNumber} cannot self-approve order release.`
    );
  }
}

/**
 * Evaluates raw material availability against live warehouse balances cleanly
 * without mutating inventory outside Inventory Engine.
 */
function evaluateMaterialAvailability({
  materialLines = [],
  balancesByProduct = new Map(),
  reserveAvailable = true
}) {
  const evaluated = [];
  let totalShortages = 0;

  for (const line of materialLines) {
    const activeProductId = line.substitutionProductId || line.componentProductId;
    const balance = balancesByProduct.get(activeProductId) || {
      onHandQty: '0.0000',
      reservedQty: '0.0000',
      valuationCost: line.unitCost || '0.0000'
    };

    const plannedDec = toDecimal(line.plannedQty);
    const alreadyReserved = toDecimal(line.reservedQty || '0');
    const alreadyIssued = toDecimal(line.issuedQty || '0');
    const neededRemaining = DecimalMaxZero(plannedDec.minus(alreadyReserved).minus(alreadyIssued));

    const availableDec = DecimalMaxZero(
      toDecimal(balance.onHandQty || '0').minus(toDecimal(balance.reservedQty || '0'))
    );

    const reservableNow = reserveAvailable
      ? neededRemaining.lte(availableDec)
        ? neededRemaining
        : availableDec
      : toDecimal('0');

    const shortageDec = DecimalMaxZero(neededRemaining.minus(reservableNow));
    if (shortageDec.gt(0)) {
      totalShortages += 1;
    }

    const nextStatus = shortageDec.gt(0)
      ? 'SHORTAGE'
      : reservableNow.gt(0) || alreadyReserved.gt(0)
        ? 'RESERVED'
        : 'PLANNED';

    evaluated.push({
      materialLineId: line.id,
      activeProductId,
      uomId: line.uomId,
      neededQty: formatQuantity(neededRemaining),
      availableQty: formatQuantity(availableDec),
      qtyToReserve: formatQuantity(reservableNow),
      shortageQty: formatQuantity(shortageDec),
      unitCost: formatMoney(balance.valuationCost || line.unitCost || '0'),
      status: nextStatus
    });
  }

  return {
    lines: evaluated,
    hasShortages: totalShortages > 0,
    shortageCount: totalShortages
  };
}

function DecimalMaxZero(dec) {
  return dec.gt(0) ? dec : toDecimal('0');
}

function calculateOperationOverheadCost({ actualMinutes, hourlyRate }) {
  const hrs = toDecimal(actualMinutes || '0').div(60);
  const cost = hrs.times(toDecimal(hourlyRate || '0'));
  return formatMoney(cost);
}

/**
 * Allocates WIP material + absorbed overhead deterministically across finished goods
 * output and wastage/scrap without rounding drift.
 */
function calculateOutputValuation({
  order,
  outputQuantity,
  wastageQuantity = '0.0000',
  priorOutputsCost = '0.0000',
  priorScrapCost = '0.0000'
}) {
  const totalWip = toDecimal(order.actualMaterialCost || '0').plus(
    toDecimal(order.actualOverheadCost || '0')
  );
  const alreadyAllocated = toDecimal(priorOutputsCost || '0').plus(
    toDecimal(priorScrapCost || '0')
  );
  const remainingWip = DecimalMaxZero(totalWip.minus(alreadyAllocated));

  const plannedDec = toDecimal(order.plannedQty || '1');
  const outDec = toDecimal(outputQuantity || '0');
  const wasteDec = toDecimal(wastageQuantity || '0');
  if (outDec.lte(0)) {
    throw new BusinessRuleError('Output quantity must be strictly positive.');
  }

  const totalUnitsProduced = toDecimal(order.completedQty || '0')
    .plus(toDecimal(order.scrapQty || '0'))
    .plus(outDec)
    .plus(wasteDec);

  let materialPlusOverheadPool = remainingWip;
  if (totalUnitsProduced.lt(plannedDec)) {
    const shareRatio = outDec.plus(wasteDec).div(plannedDec);
    const proRata = totalWip.times(shareRatio);
    materialPlusOverheadPool = proRata.lt(remainingWip) ? proRata : remainingWip;
  }

  const combinedQty = outDec.plus(wasteDec);
  const blendedUnitCost = combinedQty.gt(0)
    ? materialPlusOverheadPool.div(combinedQty)
    : toDecimal('0');

  const scrapCostDec = wasteDec.gt(0) ? blendedUnitCost.times(wasteDec) : toDecimal('0');
  const roundedScrapCost = formatMoney(scrapCostDec);
  const finishedGoodsTotal = DecimalMaxZero(
    toDecimal(formatMoney(materialPlusOverheadPool)).minus(toDecimal(roundedScrapCost))
  );
  const unitFinishedCost = outDec.gt(0) ? finishedGoodsTotal.div(outDec) : toDecimal('0');

  return {
    finishedGoodsUnitCost: formatMoney(unitFinishedCost),
    finishedGoodsTotalCost: formatMoney(finishedGoodsTotal),
    scrapCost: roundedScrapCost
  };
}

function assertVersionMatch(currentVersion, expectedVersion, entityName = 'manufacturing order') {
  if (expectedVersion !== undefined && expectedVersion !== null) {
    if (Number(expectedVersion) !== Number(currentVersion)) {
      throw new ConflictError(
        `Stale version for ${entityName}: expected ${expectedVersion}, current ${currentVersion}.`
      );
    }
  }
}

function serializeControlSettings(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    defaultCurrency: row.default_currency || 'PKR',
    rawMaterialAccountId: row.raw_material_account_id,
    wipAccountId: row.wip_account_id,
    finishedGoodsAccountId: row.finished_goods_account_id,
    overheadAbsorptionAccountId: row.overhead_absorption_account_id || null,
    scrapVarianceAccountId: row.scrap_variance_account_id || null,
    requireApprovalBeforeRelease: Boolean(row.require_approval_before_release),
    autoReserveOnRelease: Boolean(row.auto_reserve_on_release),
    autoPostGl: Boolean(row.auto_post_gl),
    defaultPlanningHorizonDays: Number(row.default_planning_horizon_days || 30),
    version: Number(row.version || 1),
    updatedAt: row.updated_at
  };
}

function serializeWorkCenter(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    departmentId: row.department_id || null,
    warehouseId: row.warehouse_id || null,
    locationId: row.location_id || null,
    workCenterCode: row.work_center_code,
    name: row.name,
    workCenterType: row.work_center_type,
    capacityUnits: formatQuantity(row.capacity_units),
    shiftHoursPerDay: String(row.shift_hours_per_day),
    currencyCode: row.currency_code || 'PKR',
    hourlyRate: formatMoney(row.hourly_rate),
    setupMinutesDefault: Number(row.setup_minutes_default || 0),
    status: row.status,
    notes: row.notes || null,
    version: Number(row.version || 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeRoutingOperation(row) {
  return {
    id: row.id,
    routingId: row.routing_id,
    operationSeq: Number(row.operation_seq),
    operationName: row.operation_name,
    workCenterId: row.work_center_id,
    workCenterCode: row.work_center_code || null,
    workCenterName: row.work_center_name || null,
    hourlyRate: row.hourly_rate ? formatMoney(row.hourly_rate) : undefined,
    setupMinutes: Number(row.setup_minutes || 0),
    runMinutesPerUnit: formatQuantity(row.run_minutes_per_unit),
    scrapAllowancePct: String(row.scrap_allowance_pct || '0.0000'),
    instructions: row.instructions || null
  };
}

function serializeRouting(row, operations = []) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    routingCode: row.routing_code,
    name: row.name,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    revisionTag: row.revision_tag,
    isDefault: Boolean(row.is_default),
    status: row.status,
    notes: row.notes || null,
    version: Number(row.version || 1),
    operations: operations.map(serializeRoutingOperation),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeMaterialLine(row) {
  return {
    id: row.id,
    productionOrderId: row.production_order_id,
    lineNumber: Number(row.line_number),
    componentProductId: row.component_product_id,
    componentSku: row.component_sku || null,
    componentName: row.component_name || null,
    substitutionProductId: row.substitution_product_id || null,
    substitutionSku: row.substitution_sku || null,
    substitutionName: row.substitution_name || null,
    substitutionReason: row.substitution_reason || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    plannedQty: formatQuantity(row.planned_qty),
    reservedQty: formatQuantity(row.reserved_qty),
    issuedQty: formatQuantity(row.issued_qty),
    consumedQty: formatQuantity(row.consumed_qty),
    scrapQty: formatQuantity(row.scrap_qty),
    returnedQty: formatQuantity(row.returned_qty),
    shortageQty: formatQuantity(row.shortage_qty),
    unitCost: formatMoney(row.unit_cost),
    totalCost: formatMoney(row.total_cost),
    inventoryReservationId: row.inventory_reservation_id || null,
    status: row.status,
    notes: row.notes || null
  };
}

function serializeOrderOperation(row) {
  return {
    id: row.id,
    productionOrderId: row.production_order_id,
    operationSeq: Number(row.operation_seq),
    operationName: row.operation_name,
    workCenterId: row.work_center_id,
    workCenterCode: row.work_center_code || null,
    workCenterName: row.work_center_name || null,
    plannedSetupMinutes: Number(row.planned_setup_minutes || 0),
    plannedRunMinutes: formatQuantity(row.planned_run_minutes),
    actualMinutes: formatQuantity(row.actual_minutes),
    processedQty: formatQuantity(row.processed_qty),
    scrapQty: formatQuantity(row.scrap_qty),
    hourlyRate: formatMoney(row.hourly_rate),
    absorbedOverheadCost: formatMoney(row.absorbed_overhead_cost),
    status: row.status,
    completedBy: row.completed_by || null,
    completedAt: row.completed_at || null,
    notes: row.notes || null
  };
}

function serializeOrderOutput(row) {
  return {
    id: row.id,
    productionOrderId: row.production_order_id,
    outputNumber: row.output_number,
    outputType: row.output_type,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    uomId: row.uom_id,
    destinationLocationId: row.destination_location_id,
    quantity: formatQuantity(row.quantity),
    wastageQty: formatQuantity(row.wastage_qty),
    unitCost: formatMoney(row.unit_cost),
    totalCost: formatMoney(row.total_cost),
    inventoryTransactionId: row.inventory_transaction_id || null,
    notes: row.notes || null,
    postedBy: row.posted_by || null,
    postedAt: row.posted_at
  };
}

function serializeReworkRequest(row) {
  return {
    id: row.id,
    productionOrderId: row.production_order_id,
    operationId: row.operation_id || null,
    reworkNumber: row.rework_number,
    reworkQty: formatQuantity(row.rework_qty),
    addedOverheadCost: formatMoney(row.added_overhead_cost),
    reason: row.reason,
    status: row.status,
    requestedBy: row.requested_by || null,
    completedBy: row.completed_by || null,
    completedAt: row.completed_at || null,
    createdAt: row.created_at
  };
}

function serializeProductionOrder(
  row,
  { materials = [], operations = [], outputs = [], reworks = [] } = {}
) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    moNumber: row.mo_number,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    routingId: row.routing_id || null,
    bomHeaderId: row.bom_header_id || null,
    bomRevisionId: row.bom_revision_id || null,
    bomRevisionSnapshot: row.bom_revision_snapshot || null,
    sourceWarehouseId: row.source_warehouse_id || null,
    sourceLocationId: row.source_location_id,
    destinationWarehouseId: row.destination_warehouse_id || null,
    destinationLocationId: row.destination_location_id,
    uomId: row.uom_id,
    plannedQty: formatQuantity(row.planned_qty),
    completedQty: formatQuantity(row.completed_qty),
    scrapQty: formatQuantity(row.scrap_qty),
    priority: row.priority,
    plannedStartDate: row.planned_start_date || null,
    plannedEndDate: row.planned_end_date || null,
    actualStartAt: row.actual_start_at || null,
    actualCompletedAt: row.actual_completed_at || null,
    status: row.status,
    currencyCode: row.currency_code || 'PKR',
    estimatedMaterialCost: formatMoney(row.estimated_material_cost),
    actualMaterialCost: formatMoney(row.actual_material_cost),
    actualOverheadCost: formatMoney(row.actual_overhead_cost),
    totalWipCost: formatMoney(row.total_wip_cost),
    scrapCost: formatMoney(row.scrap_cost),
    glIssueJournalId: row.gl_issue_journal_id || null,
    glCompletionJournalId: row.gl_completion_journal_id || null,
    mrpSuggestionId: row.mrp_suggestion_id || null,
    notes: row.notes || null,
    rejectionReason: row.rejection_reason || null,
    cancellationReason: row.cancellation_reason || null,
    createdBy: row.created_by || null,
    approvedBy: row.approved_by || null,
    releasedBy: row.released_by || null,
    closedBy: row.closed_by || null,
    version: Number(row.version || 1),
    materials: materials.map(serializeMaterialLine),
    operations: operations.map(serializeOrderOperation),
    outputs: outputs.map(serializeOrderOutput),
    reworks: reworks.map(serializeReworkRequest),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

module.exports = {
  MO_TERMINAL_STATUSES,
  MO_EXECUTABLE_STATUSES,
  assertValidMfgTransition,
  assertOrderApproveSoD,
  evaluateMaterialAvailability,
  calculateOperationOverheadCost,
  calculateOutputValuation,
  assertVersionMatch,
  serializeControlSettings,
  serializeWorkCenter,
  serializeRouting,
  serializeMaterialLine,
  serializeOrderOperation,
  serializeOrderOutput,
  serializeReworkRequest,
  serializeProductionOrder
};
