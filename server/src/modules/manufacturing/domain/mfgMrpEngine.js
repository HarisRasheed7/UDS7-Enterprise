'use strict';

const { formatMoney, formatQuantity, toDecimal } = require('@platform/shared');

function addDaysIso(isoDate, deltaDays) {
  const dt = new Date(`${isoDate}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

/**
 * Pure Material Requirements Planning (MRP) calculation engine.
 * Evaluates gross demand across production orders, confirmed sales orders, and safety stock,
 * nets against available on-hand inventory and open incoming purchase orders,
 * and produces non-mutating MRP suggestions sorted by urgency.
 */
function computeMrpPlan({
  items = [],
  planningHorizonDays = 30,
  defaultLeadTimeDays = 7,
  includeSalesOrders = true,
  includeSafetyStock = true,
  asOfDate = new Date().toISOString().slice(0, 10)
}) {
  const horizonEndDate = addDaysIso(asOfDate, planningHorizonDays);
  const suggestions = [];
  let totalShortageItems = 0;

  for (const item of items) {
    const moDemand = toDecimal(item.moDemandQty || '0');
    const salesDemand = includeSalesOrders ? toDecimal(item.salesDemandQty || '0') : toDecimal('0');
    const grossReq = moDemand.plus(salesDemand);
    const safetyStock = includeSafetyStock ? toDecimal(item.safetyStockQty || '0') : toDecimal('0');

    const totalRequired = grossReq.plus(safetyStock);
    const onHand = toDecimal(item.onHandQty || '0');
    const reserved = toDecimal(item.reservedQty || '0');
    const netAvailable = onHand.minus(reserved).gt(0) ? onHand.minus(reserved) : toDecimal('0');
    const incoming = toDecimal(item.incomingSupplyQty || '0');

    const netRequirement = totalRequired.minus(netAvailable).minus(incoming);
    if (netRequirement.lte(0)) {
      continue;
    }

    totalShortageItems += 1;
    const leadTime =
      Number.isFinite(Number(item.leadTimeDays)) && Number(item.leadTimeDays) >= 0
        ? Number(item.leadTimeDays)
        : defaultLeadTimeDays;
    const requiredDate =
      item.earliestRequiredDate && item.earliestRequiredDate <= horizonEndDate
        ? item.earliestRequiredDate
        : horizonEndDate;
    const suggestedOrderDate = addDaysIso(requiredDate, -leadTime);

    const isOverdueOrder = suggestedOrderDate <= asOfDate;
    const suggestionType = item.hasActiveRouting
      ? 'PRODUCTION_SUGGESTION'
      : isOverdueOrder && moDemand.gt(0) && netAvailable.eq(0)
        ? 'SHORTAGE_ALERT'
        : 'PURCHASE_SUGGESTION';

    const unitCost = toDecimal(item.unitCost || '0');
    const totalCost = netRequirement.times(unitCost);

    suggestions.push({
      suggestionType,
      productId: item.productId,
      productSku: item.productSku || null,
      productName: item.productName || null,
      uomId: item.uomId,
      locationId: item.locationId || null,
      requiredDate,
      suggestedOrderDate,
      leadTimeDays: leadTime,
      grossRequirementQty: formatQuantity(grossReq),
      onHandQty: formatQuantity(onHand),
      reservedQty: formatQuantity(reserved),
      incomingSupplyQty: formatQuantity(incoming),
      safetyStockQty: formatQuantity(safetyStock),
      netRequirementQty: formatQuantity(netRequirement),
      currencyCode: item.currencyCode || 'PKR',
      estimatedUnitCost: formatMoney(unitCost),
      estimatedTotalCost: formatMoney(totalCost)
    });
  }

  suggestions.sort((a, b) => a.suggestedOrderDate.localeCompare(b.suggestedOrderDate));

  return {
    horizonEndDate,
    totalItemsEvaluated: items.length,
    totalShortageItems,
    totalSuggestions: suggestions.length,
    suggestions
  };
}

function serializeMrpRun(row, suggestions = []) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    runNumber: row.run_number,
    planningHorizonDays: Number(row.planning_horizon_days),
    horizonEndDate: row.horizon_end_date,
    includeSalesOrders: Boolean(row.include_sales_orders),
    includeSafetyStock: Boolean(row.include_safety_stock),
    totalItemsEvaluated: Number(row.total_items_evaluated || 0),
    totalShortageItems: Number(row.total_shortage_items || 0),
    totalSuggestions: Number(row.total_suggestions || 0),
    status: row.status,
    notes: row.notes || null,
    runBy: row.run_by || null,
    createdAt: row.created_at,
    suggestions: suggestions.map(serializeMrpSuggestion)
  };
}

function serializeMrpSuggestion(row) {
  return {
    id: row.id,
    mrpRunId: row.mrp_run_id,
    suggestionNumber: row.suggestion_number,
    suggestionType: row.suggestion_type,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    locationId: row.location_id || null,
    requiredDate: row.required_date,
    suggestedOrderDate: row.suggested_order_date,
    leadTimeDays: Number(row.lead_time_days || 0),
    grossRequirementQty: formatQuantity(row.gross_requirement_qty),
    onHandQty: formatQuantity(row.on_hand_qty),
    reservedQty: formatQuantity(row.reserved_qty),
    incomingSupplyQty: formatQuantity(row.incoming_supply_qty),
    safetyStockQty: formatQuantity(row.safety_stock_qty),
    netRequirementQty: formatQuantity(row.net_requirement_qty),
    currencyCode: row.currency_code || 'PKR',
    estimatedUnitCost: formatMoney(row.estimated_unit_cost),
    estimatedTotalCost: formatMoney(row.estimated_total_cost),
    status: row.status,
    convertedEntityType: row.converted_entity_type || null,
    convertedEntityId: row.converted_entity_id || null,
    convertedDocumentNumber: row.converted_document_number || null,
    convertedAt: row.converted_at || null
  };
}

module.exports = {
  addDaysIso,
  computeMrpPlan,
  serializeMrpRun,
  serializeMrpSuggestion
};
