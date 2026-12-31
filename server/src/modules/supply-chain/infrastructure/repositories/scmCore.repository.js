'use strict';

const { formatDateColumn } = require('./scmCommon.repository');

function normalizeRunRow(row) {
  if (!row) return null;
  return {
    ...row,
    horizon_start: formatDateColumn(row.horizon_start),
    horizon_end: formatDateColumn(row.horizon_end)
  };
}

function normalizeRecRow(row) {
  if (!row) return null;
  return {
    ...row,
    suggested_order_date: formatDateColumn(row.suggested_order_date),
    expected_arrival_date: formatDateColumn(row.expected_arrival_date)
  };
}

function normalizeScorecardRow(row) {
  if (!row) return null;
  return {
    ...row,
    period_start: formatDateColumn(row.period_start),
    period_end: formatDateColumn(row.period_end)
  };
}

async function createPolicy(client, data) {
  const { rows } = await client.query(
    `INSERT INTO scm_replenishment_policies (
       organization_id, company_id, branch_id, policy_code, product_id, uom_id, location_id,
       warehouse_id, source_warehouse_id, preferred_supplier_id, replenishment_method,
       min_stock_qty, max_stock_qty, reorder_point_qty, safety_stock_qty, order_multiple_qty,
       lead_time_days, review_cycle_days, service_level_pct, annual_demand_qty,
       holding_cost_rate_pct, ordering_cost_pkr, unit_cost_pkr, currency_code, status, notes,
       created_by, updated_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$27)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId,
      data.branchId || null,
      data.policyCode,
      data.productId,
      data.uomId,
      data.locationId,
      data.warehouseId || null,
      data.sourceWarehouseId || null,
      data.preferredSupplierId || null,
      data.replenishmentMethod,
      data.minStockQty,
      data.maxStockQty,
      data.reorderPointQty,
      data.safetyStockQty,
      data.orderMultipleQty,
      data.leadTimeDays,
      data.reviewCycleDays,
      data.serviceLevelPct,
      data.annualDemandQty,
      data.holdingCostRatePct,
      data.orderingCostPkr,
      data.unitCostPkr,
      data.currencyCode || 'PKR',
      data.status || 'ACTIVE',
      data.notes || null,
      data.createdBy || null
    ]
  );
  return rows[0];
}

async function updatePolicy(client, organizationId, policyId, fields) {
  const { rows } = await client.query(
    `UPDATE scm_replenishment_policies
     SET warehouse_id = CASE WHEN $3::boolean THEN $4::uuid ELSE warehouse_id END,
         source_warehouse_id = CASE WHEN $5::boolean THEN $6::uuid ELSE source_warehouse_id END,
         preferred_supplier_id = CASE WHEN $7::boolean THEN $8::uuid ELSE preferred_supplier_id END,
         replenishment_method = COALESCE($9::varchar, replenishment_method),
         min_stock_qty = COALESCE($10::numeric, min_stock_qty),
         max_stock_qty = COALESCE($11::numeric, max_stock_qty),
         reorder_point_qty = COALESCE($12::numeric, reorder_point_qty),
         safety_stock_qty = COALESCE($13::numeric, safety_stock_qty),
         order_multiple_qty = COALESCE($14::numeric, order_multiple_qty),
         lead_time_days = COALESCE($15::int, lead_time_days),
         review_cycle_days = COALESCE($16::int, review_cycle_days),
         service_level_pct = COALESCE($17::numeric, service_level_pct),
         annual_demand_qty = COALESCE($18::numeric, annual_demand_qty),
         holding_cost_rate_pct = COALESCE($19::numeric, holding_cost_rate_pct),
         ordering_cost_pkr = COALESCE($20::numeric, ordering_cost_pkr),
         unit_cost_pkr = COALESCE($21::numeric, unit_cost_pkr),
         status = COALESCE($22::varchar, status),
         notes = CASE WHEN $23::boolean THEN $24::text ELSE notes END,
         updated_by = $25::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      policyId,
      fields.warehouseId !== undefined,
      fields.warehouseId ?? null,
      fields.sourceWarehouseId !== undefined,
      fields.sourceWarehouseId ?? null,
      fields.preferredSupplierId !== undefined,
      fields.preferredSupplierId ?? null,
      fields.replenishmentMethod ?? null,
      fields.minStockQty ?? null,
      fields.maxStockQty ?? null,
      fields.reorderPointQty ?? null,
      fields.safetyStockQty ?? null,
      fields.orderMultipleQty ?? null,
      fields.leadTimeDays ?? null,
      fields.reviewCycleDays ?? null,
      fields.serviceLevelPct ?? null,
      fields.annualDemandQty ?? null,
      fields.holdingCostRatePct ?? null,
      fields.orderingCostPkr ?? null,
      fields.unitCostPkr ?? null,
      fields.status ?? null,
      fields.notes !== undefined,
      fields.notes ?? null,
      fields.updatedBy ?? null
    ]
  );
  return rows[0] || null;
}

async function findPolicyById(client, organizationId, policyId) {
  const { rows } = await client.query(
    `SELECT pol.*,
            p.sku AS product_sku,
            p.name AS product_name,
            p.standard_cost,
            u.code AS uom_code,
            l.code AS location_code,
            l.name AS location_name,
            s.supplier_code,
            s.display_name AS supplier_name
     FROM scm_replenishment_policies pol
     INNER JOIN products p ON p.organization_id = pol.organization_id AND p.id = pol.product_id
     INNER JOIN units_of_measure u ON u.organization_id = pol.organization_id AND u.id = pol.uom_id
     INNER JOIN locations l ON l.organization_id = pol.organization_id AND l.id = pol.location_id
     LEFT JOIN suppliers s ON s.organization_id = pol.organization_id AND s.id = pol.preferred_supplier_id
     WHERE pol.organization_id = $1 AND pol.id = $2
     LIMIT 1`,
    [organizationId, policyId]
  );
  return rows[0] || null;
}

async function listPolicies(
  client,
  organizationId,
  { status = null, method = null, companyId = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT pol.*,
            p.sku AS product_sku,
            p.name AS product_name,
            p.standard_cost,
            u.code AS uom_code,
            l.code AS location_code,
            l.name AS location_name,
            s.supplier_code,
            s.display_name AS supplier_name
     FROM scm_replenishment_policies pol
     INNER JOIN products p ON p.organization_id = pol.organization_id AND p.id = pol.product_id
     INNER JOIN units_of_measure u ON u.organization_id = pol.organization_id AND u.id = pol.uom_id
     INNER JOIN locations l ON l.organization_id = pol.organization_id AND l.id = pol.location_id
     LEFT JOIN suppliers s ON s.organization_id = pol.organization_id AND s.id = pol.preferred_supplier_id
     WHERE pol.organization_id = $1
       AND ($2::varchar IS NULL OR pol.status = $2::varchar)
       AND ($3::varchar IS NULL OR pol.replenishment_method = $3::varchar)
       AND ($4::uuid IS NULL OR pol.company_id = $4::uuid)
     ORDER BY pol.created_at DESC
     LIMIT $5`,
    [organizationId, status, method, companyId, safeLimit]
  );
  return rows;
}

async function createRun(client, data) {
  const { rows } = await client.query(
    `INSERT INTO scm_replenishment_runs (
       organization_id, company_id, branch_id, run_number, run_name, horizon_start, horizon_end,
       include_open_sales_demand, include_manufacturing_demand, status,
       total_policies_evaluated, total_recommendations_count, total_shortfall_qty,
       estimated_total_cost_pkr, notes, created_by, submitted_by, submitted_at, updated_by
     )
     VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$16)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId,
      data.branchId || null,
      data.runNumber,
      data.runName,
      data.horizonStart,
      data.horizonEnd,
      Boolean(data.includeOpenSalesDemand),
      Boolean(data.includeManufacturingDemand),
      data.status || 'DRAFT',
      data.totalPoliciesEvaluated || 0,
      data.totalRecommendationsCount || 0,
      data.totalShortfallQty || '0.0000',
      data.estimatedTotalCostPkr || '0.0000',
      data.notes || null,
      data.createdBy || null,
      data.submittedBy || null,
      data.submittedBy ? new Date().toISOString() : null
    ]
  );
  return normalizeRunRow(rows[0]);
}

async function insertRecommendations(client, recs) {
  const inserted = [];
  for (const r of recs) {
    const { rows } = await client.query(
      `INSERT INTO scm_replenishment_recommendations (
         organization_id, run_id, policy_id, recommendation_number, product_id, uom_id,
         location_id, warehouse_id, source_warehouse_id, preferred_supplier_id, action_type,
         on_hand_qty, reserved_qty, incoming_po_qty, open_demand_qty, net_available_qty,
         target_stock_qty, recommended_qty, lead_time_days, suggested_order_date, expected_arrival_date,
         estimated_unit_cost_pkr, estimated_total_cost_pkr, priority, explanation,
         calculation_breakdown, status
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::date,$21::date,$22,$23,$24,$25,$26::jsonb,'RECOMMENDED')
       RETURNING *`,
      [
        r.organizationId,
        r.runId,
        r.policyId,
        r.recommendationNumber,
        r.productId,
        r.uomId,
        r.locationId,
        r.warehouseId || null,
        r.sourceWarehouseId || null,
        r.preferredSupplierId || null,
        r.actionType,
        r.onHandQty,
        r.reservedQty,
        r.incomingPoQty,
        r.openDemandQty,
        r.netAvailableQty,
        r.targetStockQty,
        r.recommendedQty,
        r.leadTimeDays,
        r.suggestedOrderDate,
        r.expectedArrivalDate,
        r.estimatedUnitCostPkr,
        r.estimatedTotalCostPkr,
        r.priority,
        r.explanation,
        JSON.stringify(r.calculationBreakdown || {})
      ]
    );
    inserted.push(normalizeRecRow(rows[0]));
  }
  return inserted;
}

async function findRunById(client, organizationId, runId) {
  const { rows } = await client.query(
    `SELECT * FROM scm_replenishment_runs
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, runId]
  );
  if (!rows[0]) return null;

  const { rows: recs } = await client.query(
    `SELECT rec.*,
            p.sku AS product_sku,
            p.name AS product_name,
            u.code AS uom_code,
            l.code AS location_code,
            s.supplier_code,
            s.display_name AS supplier_name
     FROM scm_replenishment_recommendations rec
     INNER JOIN products p ON p.organization_id = rec.organization_id AND p.id = rec.product_id
     INNER JOIN units_of_measure u ON u.organization_id = rec.organization_id AND u.id = rec.uom_id
     INNER JOIN locations l ON l.organization_id = rec.organization_id AND l.id = rec.location_id
     LEFT JOIN suppliers s ON s.organization_id = rec.organization_id AND s.id = rec.preferred_supplier_id
     WHERE rec.organization_id = $1 AND rec.run_id = $2
     ORDER BY rec.created_at ASC`,
    [organizationId, runId]
  );

  return {
    ...normalizeRunRow(rows[0]),
    recommendations: recs.map(normalizeRecRow)
  };
}

async function listRuns(client, organizationId, { status = null, limit = 100 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT * FROM scm_replenishment_runs
     WHERE organization_id = $1
       AND ($2::varchar IS NULL OR status = $2::varchar)
     ORDER BY created_at DESC
     LIMIT $3`,
    [organizationId, status, safeLimit]
  );
  return rows.map(normalizeRunRow);
}

async function updateRunDecision(
  client,
  organizationId,
  runId,
  { nextRunStatus, nextRecStatus = null, rejectionReason = null, actorUserId = null }
) {
  const { rows } = await client.query(
    `UPDATE scm_replenishment_runs
     SET status = $3::varchar,
         rejection_reason = COALESCE($4::text, rejection_reason),
         submitted_by = CASE WHEN $3::varchar = 'PENDING_APPROVAL' THEN COALESCE(submitted_by, $5::uuid) ELSE submitted_by END,
         submitted_at = CASE WHEN $3::varchar = 'PENDING_APPROVAL' THEN COALESCE(submitted_at, NOW()) ELSE submitted_at END,
         approved_by = CASE WHEN $3::varchar = 'APPROVED' THEN $5::uuid ELSE approved_by END,
         approved_at = CASE WHEN $3::varchar = 'APPROVED' THEN NOW() ELSE approved_at END,
         updated_by = $5::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, runId, nextRunStatus, rejectionReason, actorUserId]
  );

  if (nextRecStatus) {
    await client.query(
      `UPDATE scm_replenishment_recommendations
       SET status = $3::varchar
       WHERE organization_id = $1 AND run_id = $2 AND status IN ('RECOMMENDED', 'APPROVED')`,
      [organizationId, runId, nextRecStatus]
    );
  }

  return normalizeRunRow(rows[0]);
}

async function findRecommendationById(client, organizationId, recId) {
  const { rows } = await client.query(
    `SELECT rec.*,
            p.sku AS product_sku,
            p.name AS product_name,
            u.code AS uom_code,
            l.code AS location_code,
            s.supplier_code,
            s.display_name AS supplier_name
     FROM scm_replenishment_recommendations rec
     INNER JOIN products p ON p.organization_id = rec.organization_id AND p.id = rec.product_id
     INNER JOIN units_of_measure u ON u.organization_id = rec.organization_id AND u.id = rec.uom_id
     INNER JOIN locations l ON l.organization_id = rec.organization_id AND l.id = rec.location_id
     LEFT JOIN suppliers s ON s.organization_id = rec.organization_id AND s.id = rec.preferred_supplier_id
     WHERE rec.organization_id = $1 AND rec.id = $2
     LIMIT 1`,
    [organizationId, recId]
  );
  return normalizeRecRow(rows[0]);
}

async function markRecommendationConverted(
  client,
  organizationId,
  recId,
  { runId, entityType, entityId, documentNumber, convertedBy }
) {
  const { rows } = await client.query(
    `UPDATE scm_replenishment_recommendations
     SET status = 'CONVERTED',
         converted_entity_type = $3::varchar,
         converted_entity_id = $4::uuid,
         converted_document_number = $5::varchar,
         converted_by = $6::uuid,
         converted_at = NOW()
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, recId, entityType, entityId, documentNumber, convertedBy]
  );

  // Sync parent run status (EXECUTED if all approved recs converted, else PARTIALLY_EXECUTED)
  const { rows: remaining } = await client.query(
    `SELECT COUNT(*)::int AS pending_count
     FROM scm_replenishment_recommendations
     WHERE organization_id = $1 AND run_id = $2 AND status = 'APPROVED'`,
    [organizationId, runId]
  );
  const nextRunStatus = remaining[0]?.pending_count === 0 ? 'EXECUTED' : 'PARTIALLY_EXECUTED';
  await client.query(
    `UPDATE scm_replenishment_runs
     SET status = $3::varchar, updated_by = $4::uuid, version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, runId, nextRunStatus, convertedBy]
  );

  return normalizeRecRow(rows[0]);
}

async function createSupplierScorecard(client, data) {
  const { rows } = await client.query(
    `INSERT INTO scm_supplier_scorecards (
       organization_id, company_id, scorecard_number, supplier_id, evaluation_period,
       period_start, period_end, total_po_count, total_receipt_count,
       on_time_delivery_rate_pct, quality_pass_rate_pct, fill_rate_pct,
       avg_lead_time_days, promised_lead_time_days, lead_time_variance_days,
       total_spend_pkr, currency_code, overall_score_pct, performance_tier,
       metrics_breakdown, notes, evaluated_by
     )
     VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId,
      data.scorecardNumber,
      data.supplierId,
      data.evaluationPeriod,
      data.periodStart,
      data.periodEnd,
      data.totalPoCount,
      data.totalReceiptCount,
      data.onTimeDeliveryRatePct,
      data.qualityPassRatePct,
      data.fillRatePct,
      data.avgLeadTimeDays,
      data.promisedLeadTimeDays,
      data.leadTimeVarianceDays,
      data.totalSpendPkr,
      'PKR',
      data.overallScorePct,
      data.performanceTier,
      JSON.stringify(data.metricsBreakdown || {}),
      data.notes || null,
      data.evaluatedBy || null
    ]
  );
  return normalizeScorecardRow(rows[0]);
}

async function listSupplierScorecards(
  client,
  organizationId,
  { supplierId = null, performanceTier = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT sc.*, s.supplier_code, s.display_name AS supplier_name
     FROM scm_supplier_scorecards sc
     INNER JOIN suppliers s ON s.organization_id = sc.organization_id AND s.id = sc.supplier_id
     WHERE sc.organization_id = $1
       AND ($2::uuid IS NULL OR sc.supplier_id = $2::uuid)
       AND ($3::varchar IS NULL OR sc.performance_tier = $3::varchar)
     ORDER BY sc.created_at DESC
     LIMIT $4`,
    [organizationId, supplierId, performanceTier, safeLimit]
  );
  return rows.map(normalizeScorecardRow);
}

async function createSupplyRisk(client, data) {
  const { rows } = await client.query(
    `INSERT INTO scm_supply_risks (
       organization_id, company_id, branch_id, risk_number, risk_type, severity,
       product_id, supplier_id, location_id, recommendation_id, title, description,
       mitigation_plan, estimated_exposure_pkr, currency_code, status, owner_user_id, identified_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'PKR','OPEN',$15,$16)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId,
      data.branchId || null,
      data.riskNumber,
      data.riskType,
      data.severity,
      data.productId || null,
      data.supplierId || null,
      data.locationId || null,
      data.recommendationId || null,
      data.title,
      data.description,
      data.mitigationPlan || null,
      data.estimatedExposurePkr || '0.0000',
      data.ownerUserId || null,
      data.identifiedBy || null
    ]
  );
  return rows[0];
}

async function findRiskById(client, organizationId, riskId) {
  const { rows } = await client.query(
    `SELECT r.*,
            p.sku AS product_sku,
            s.supplier_code,
            s.display_name AS supplier_name,
            l.code AS location_code
     FROM scm_supply_risks r
     LEFT JOIN products p ON p.organization_id = r.organization_id AND p.id = r.product_id
     LEFT JOIN suppliers s ON s.organization_id = r.organization_id AND s.id = r.supplier_id
     LEFT JOIN locations l ON l.organization_id = r.organization_id AND l.id = r.location_id
     WHERE r.organization_id = $1 AND r.id = $2
     LIMIT 1`,
    [organizationId, riskId]
  );
  return rows[0] || null;
}

async function listSupplyRisks(
  client,
  organizationId,
  { status = null, severity = null, riskType = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT r.*,
            p.sku AS product_sku,
            s.supplier_code,
            s.display_name AS supplier_name,
            l.code AS location_code
     FROM scm_supply_risks r
     LEFT JOIN products p ON p.organization_id = r.organization_id AND p.id = r.product_id
     LEFT JOIN suppliers s ON s.organization_id = r.organization_id AND s.id = r.supplier_id
     LEFT JOIN locations l ON l.organization_id = r.organization_id AND l.id = r.location_id
     WHERE r.organization_id = $1
       AND ($2::varchar IS NULL OR r.status = $2::varchar)
       AND ($3::varchar IS NULL OR r.severity = $3::varchar)
       AND ($4::varchar IS NULL OR r.risk_type = $4::varchar)
     ORDER BY r.created_at DESC
     LIMIT $5`,
    [organizationId, status, severity, riskType, safeLimit]
  );
  return rows;
}

async function updateSupplyRisk(
  client,
  organizationId,
  riskId,
  {
    severity = null,
    status = null,
    mitigationPlan = undefined,
    estimatedExposurePkr = null,
    actorUserId = null
  }
) {
  const { rows } = await client.query(
    `UPDATE scm_supply_risks
     SET severity = COALESCE($3::varchar, severity),
         status = COALESCE($4::varchar, status),
         mitigation_plan = CASE WHEN $5::boolean THEN $6::text ELSE mitigation_plan END,
         estimated_exposure_pkr = COALESCE($7::numeric, estimated_exposure_pkr),
         resolved_by = CASE WHEN $4::varchar IN ('MITIGATED', 'CLOSED') THEN $8::uuid ELSE resolved_by END,
         resolved_at = CASE WHEN $4::varchar IN ('MITIGATED', 'CLOSED') THEN NOW() ELSE resolved_at END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      riskId,
      severity,
      status,
      mitigationPlan !== undefined,
      mitigationPlan ?? null,
      estimatedExposurePkr,
      actorUserId
    ]
  );
  return rows[0] || null;
}

async function insertKpiSnapshot(client, data) {
  const { rows } = await client.query(
    `INSERT INTO scm_kpi_snapshots (
       organization_id, company_id, snapshot_date, fill_rate_pct, stock_turnover_ratio,
       avg_lead_time_days, on_time_supplier_pct, service_level_pct, active_stockout_risks,
       total_inventory_value_pkr, open_po_value_pkr, currency_code, metrics, created_by
     )
     VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,'PKR',$12::jsonb,$13)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.snapshotDate,
      data.fillRatePct,
      data.stockTurnoverRatio,
      data.avgLeadTimeDays,
      data.onTimeSupplierPct,
      data.serviceLevelPct,
      data.activeStockoutRisks,
      data.totalInventoryValuePkr,
      data.openPoValuePkr,
      JSON.stringify(data.metrics || {}),
      data.createdBy || null
    ]
  );
  return rows[0];
}

async function getDashboardMetrics(client, organizationId) {
  const { rows } = await client.query(
    `SELECT
       (SELECT COUNT(*)::int FROM scm_replenishment_policies WHERE organization_id = $1 AND status = 'ACTIVE') AS active_policies_count,
       (SELECT COUNT(*)::int FROM scm_replenishment_runs WHERE organization_id = $1) AS total_runs_count,
       (SELECT COUNT(*)::int FROM scm_replenishment_recommendations WHERE organization_id = $1 AND status = 'APPROVED') AS pending_execution_count,
       (SELECT COUNT(*)::int FROM scm_replenishment_recommendations WHERE organization_id = $1 AND status = 'CONVERTED') AS converted_count,
       (SELECT COALESCE(AVG(overall_score_pct), 100)::numeric(6,2)::text FROM scm_supplier_scorecards WHERE organization_id = $1) AS avg_supplier_score_pct,
       (SELECT COALESCE(AVG(on_time_delivery_rate_pct), 100)::numeric(6,2)::text FROM scm_supplier_scorecards WHERE organization_id = $1) AS avg_on_time_pct,
       (SELECT COALESCE(AVG(avg_lead_time_days), 0)::numeric(10,2)::text FROM scm_supplier_scorecards WHERE organization_id = $1) AS avg_lead_time_days,
       (SELECT COUNT(*)::int FROM scm_supply_risks WHERE organization_id = $1 AND status IN ('OPEN', 'MITIGATING')) AS open_risks_count,
       (SELECT COALESCE(SUM(estimated_exposure_pkr), 0)::text FROM scm_supply_risks WHERE organization_id = $1 AND status IN ('OPEN', 'MITIGATING')) AS open_risk_exposure_pkr`,
    [organizationId]
  );
  return rows[0];
}

module.exports = {
  createPolicy,
  updatePolicy,
  findPolicyById,
  listPolicies,
  createRun,
  insertRecommendations,
  findRunById,
  listRuns,
  updateRunDecision,
  findRecommendationById,
  markRecommendationConverted,
  createSupplierScorecard,
  listSupplierScorecards,
  createSupplyRisk,
  findRiskById,
  listSupplyRisks,
  updateSupplyRisk,
  insertKpiSnapshot,
  getDashboardMetrics
};
