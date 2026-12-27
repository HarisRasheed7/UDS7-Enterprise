'use strict';

const domain = require('../../domain');

async function collectMrpInputSnapshot(client, organizationId) {
  const { rows } = await client.query(
    `WITH bal AS (
       SELECT product_id,
              COALESCE(SUM(on_hand_qty), 0)::numeric(20, 4) AS on_hand_qty,
              COALESCE(SUM(reserved_qty), 0)::numeric(20, 4) AS reserved_qty,
              MIN(location_id::text)::uuid AS primary_location_id
       FROM inventory_stock_balances
       WHERE organization_id = $1
       GROUP BY product_id
     ),
     mo_dem AS (
       SELECT COALESCE(ml.substitution_product_id, ml.component_product_id) AS product_id,
              COALESCE(SUM(GREATEST(0, ml.planned_qty - ml.issued_qty)), 0)::numeric(20, 4) AS demand_qty,
              COALESCE(SUM(GREATEST(0, ml.reserved_qty - ml.issued_qty)), 0)::numeric(20, 4) AS open_reserved_qty,
              MIN(mo.planned_end_date) AS earliest_date
       FROM mfg_order_material_lines ml
       INNER JOIN mfg_production_orders mo
         ON mo.organization_id = ml.organization_id AND mo.id = ml.production_order_id
       WHERE ml.organization_id = $1
         AND mo.status IN ('DRAFT', 'PENDING_APPROVAL', 'RELEASED', 'IN_PROGRESS')
       GROUP BY COALESCE(ml.substitution_product_id, ml.component_product_id)
     ),
     so_dem AS (
       SELECT sol.product_id,
              COALESCE(SUM(GREATEST(0, sol.ordered_qty - sol.delivered_qty - sol.cancelled_qty)), 0)::numeric(20, 4) AS demand_qty,
              COALESCE(SUM(GREATEST(0, sol.reserved_qty - sol.delivered_qty - sol.cancelled_qty)), 0)::numeric(20, 4) AS open_reserved_qty,
              MIN(so.requested_delivery_date) AS earliest_date
       FROM sales_order_lines sol
       INNER JOIN sales_orders so
         ON so.organization_id = sol.organization_id AND so.id = sol.sales_order_id
       WHERE sol.organization_id = $1
         AND so.status IN ('CONFIRMED', 'PARTIALLY_FULFILLED')
       GROUP BY sol.product_id
     ),
     po_sup AS (
       SELECT pol.product_id,
              COALESCE(SUM(GREATEST(0, pol.ordered_qty - pol.received_qty - pol.cancelled_qty)), 0)::numeric(20, 4) AS incoming_qty
       FROM purchase_order_lines pol
       INNER JOIN purchase_orders po
         ON po.organization_id = pol.organization_id AND po.id = pol.purchase_order_id
       WHERE pol.organization_id = $1
         AND po.status IN ('APPROVED', 'ISSUED', 'PARTIALLY_RECEIVED')
       GROUP BY pol.product_id
     ),
     rt AS (
       SELECT product_id, TRUE AS has_routing
       FROM mfg_routings
       WHERE organization_id = $1 AND status = 'ACTIVE'
       GROUP BY product_id
     ),
     bom_act AS (
       SELECT product_id, TRUE AS has_bom
       FROM bom_headers
       WHERE organization_id = $1 AND status = 'ACTIVE' AND active_revision_id IS NOT NULL
       GROUP BY product_id
     )
     SELECT p.id AS product_id,
            p.sku AS product_sku,
            p.name AS product_name,
            p.default_uom_id AS uom_id,
            p.standard_cost AS unit_cost,
            p.currency_code,
            p.inventory_config,
            bal.primary_location_id AS location_id,
            COALESCE(bal.on_hand_qty, 0)::numeric(20, 4) AS on_hand_qty,
            GREATEST(
              0,
              COALESCE(bal.reserved_qty, 0) - COALESCE(mo_dem.open_reserved_qty, 0) - COALESCE(so_dem.open_reserved_qty, 0)
            )::numeric(20, 4) AS reserved_qty,
            COALESCE(mo_dem.demand_qty, 0)::numeric(20, 4) AS mo_demand_qty,
            COALESCE(so_dem.demand_qty, 0)::numeric(20, 4) AS sales_demand_qty,
            COALESCE(po_sup.incoming_qty, 0)::numeric(20, 4) AS incoming_supply_qty,
            (COALESCE(rt.has_routing, FALSE) OR COALESCE(bom_act.has_bom, FALSE)) AS has_active_routing,
            LEAST(mo_dem.earliest_date, so_dem.earliest_date) AS earliest_required_date
     FROM products p
     LEFT JOIN bal ON bal.product_id = p.id
     LEFT JOIN mo_dem ON mo_dem.product_id = p.id
     LEFT JOIN so_dem ON so_dem.product_id = p.id
     LEFT JOIN po_sup ON po_sup.product_id = p.id
     LEFT JOIN rt ON rt.product_id = p.id
     LEFT JOIN bom_act ON bom_act.product_id = p.id
     WHERE p.organization_id = $1
       AND p.status = 'ACTIVE'
       AND p.product_type NOT IN ('SERVICE', 'DIGITAL')`,
    [organizationId]
  );

  return rows.map((r) => {
    const cfg = r.inventory_config || {};
    const safetyStockQty = cfg.safetyStockQty ?? cfg.safety_stock ?? cfg.reorderLevel ?? '0.0000';
    const leadTimeDays = cfg.leadTimeDays ?? cfg.lead_time_days;
    return {
      productId: r.product_id,
      productSku: r.product_sku,
      productName: r.product_name,
      uomId: r.uom_id,
      locationId: r.location_id || null,
      unitCost: r.unit_cost,
      currencyCode: r.currency_code || 'PKR',
      onHandQty: r.on_hand_qty,
      reservedQty: r.reserved_qty,
      moDemandQty: r.mo_demand_qty,
      salesDemandQty: r.sales_demand_qty,
      incomingSupplyQty: r.incoming_supply_qty,
      safetyStockQty: String(safetyStockQty),
      leadTimeDays:
        leadTimeDays !== undefined && leadTimeDays !== null ? Number(leadTimeDays) : null,
      hasActiveRouting: Boolean(r.has_active_routing),
      earliestRequiredDate: r.earliest_required_date || null
    };
  });
}

async function insertMrpRun(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO mfg_mrp_runs (
       organization_id, company_id, branch_id, run_number, planning_horizon_days,
       horizon_end_date, include_sales_orders, include_safety_stock,
       total_items_evaluated, total_shortage_items, total_suggestions, status, notes, run_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'COMPLETED', $12, $13)
     RETURNING *`,
    [
      organizationId,
      data.companyId || null,
      data.branchId || null,
      data.runNumber,
      data.planningHorizonDays,
      data.horizonEndDate,
      data.includeSalesOrders !== false,
      data.includeSafetyStock !== false,
      data.totalItemsEvaluated,
      data.totalShortageItems,
      data.totalSuggestions,
      data.notes || null,
      data.runBy || null
    ]
  );
  return rows[0];
}

async function insertMrpSuggestion(client, organizationId, mrpRunId, sug) {
  const { rows } = await client.query(
    `INSERT INTO mfg_mrp_suggestions (
       organization_id, mrp_run_id, suggestion_number, suggestion_type,
       product_id, uom_id, location_id, required_date, suggested_order_date, lead_time_days,
       gross_requirement_qty, on_hand_qty, reserved_qty, incoming_supply_qty,
       safety_stock_qty, net_requirement_qty, currency_code, estimated_unit_cost,
       estimated_total_cost, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 'OPEN')
     RETURNING *`,
    [
      organizationId,
      mrpRunId,
      sug.suggestionNumber,
      sug.suggestionType,
      sug.productId,
      sug.uomId,
      sug.locationId || null,
      sug.requiredDate,
      sug.suggestedOrderDate,
      sug.leadTimeDays,
      sug.grossRequirementQty,
      sug.onHandQty,
      sug.reservedQty,
      sug.incomingSupplyQty,
      sug.safetyStockQty,
      sug.netRequirementQty,
      sug.currencyCode || 'PKR',
      sug.estimatedUnitCost || '0.0000',
      sug.estimatedTotalCost || '0.0000'
    ]
  );
  return rows[0];
}

async function listMrpRuns(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM mfg_mrp_runs WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [organizationId]
  );
  return rows.map((r) => domain.serializeMrpRun(r));
}

async function findMrpRunById(client, organizationId, runId) {
  const { rows } = await client.query(
    `SELECT * FROM mfg_mrp_runs WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, runId]
  );
  if (!rows[0]) return null;
  const { rows: sugRows } = await client.query(
    `SELECT s.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM mfg_mrp_suggestions s
     INNER JOIN products p ON p.organization_id = s.organization_id AND p.id = s.product_id
     INNER JOIN units_of_measure u ON u.organization_id = s.organization_id AND u.id = s.uom_id
     WHERE s.organization_id = $1 AND s.mrp_run_id = $2
     ORDER BY s.suggested_order_date ASC`,
    [organizationId, runId]
  );
  return domain.serializeMrpRun(rows[0], sugRows);
}

async function findMrpSuggestionById(
  client,
  organizationId,
  suggestionId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? 'FOR UPDATE OF s' : '';
  const { rows } = await client.query(
    `SELECT s.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM mfg_mrp_suggestions s
     INNER JOIN products p ON p.organization_id = s.organization_id AND p.id = s.product_id
     INNER JOIN units_of_measure u ON u.organization_id = s.organization_id AND u.id = s.uom_id
     WHERE s.organization_id = $1 AND s.id = $2
     ${lockClause}
     LIMIT 1`,
    [organizationId, suggestionId]
  );
  return rows[0] ? domain.serializeMrpSuggestion(rows[0]) : null;
}

async function markMrpSuggestionConverted(
  client,
  organizationId,
  suggestionId,
  { entityType, entityId, documentNumber, convertedBy }
) {
  const { rows } = await client.query(
    `UPDATE mfg_mrp_suggestions
     SET status = 'CONVERTED',
         converted_entity_type = $3,
         converted_entity_id = $4,
         converted_document_number = $5,
         converted_by = $6,
         converted_at = NOW(),
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, suggestionId, entityType, entityId, documentNumber, convertedBy || null]
  );
  return domain.serializeMrpSuggestion(rows[0]);
}

module.exports = {
  collectMrpInputSnapshot,
  insertMrpRun,
  insertMrpSuggestion,
  listMrpRuns,
  findMrpRunById,
  findMrpSuggestionById,
  markMrpSuggestionConverted
};
