'use strict';

const domain = require('../../domain');

async function getControlSettings(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM mfg_control_settings WHERE organization_id = $1 LIMIT 1`,
    [organizationId]
  );
  return rows[0] ? domain.serializeControlSettings(rows[0]) : null;
}

async function upsertControlSettings(client, organizationId, payload, updatedBy = null) {
  const { rows } = await client.query(
    `INSERT INTO mfg_control_settings (
       organization_id, default_currency, raw_material_account_id, wip_account_id,
       finished_goods_account_id, overhead_absorption_account_id, scrap_variance_account_id,
       require_approval_before_release, auto_reserve_on_release, auto_post_gl,
       default_planning_horizon_days, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (organization_id)
     DO UPDATE SET
       default_currency = EXCLUDED.default_currency,
       raw_material_account_id = EXCLUDED.raw_material_account_id,
       wip_account_id = EXCLUDED.wip_account_id,
       finished_goods_account_id = EXCLUDED.finished_goods_account_id,
       overhead_absorption_account_id = EXCLUDED.overhead_absorption_account_id,
       scrap_variance_account_id = EXCLUDED.scrap_variance_account_id,
       require_approval_before_release = EXCLUDED.require_approval_before_release,
       auto_reserve_on_release = EXCLUDED.auto_reserve_on_release,
       auto_post_gl = EXCLUDED.auto_post_gl,
       default_planning_horizon_days = EXCLUDED.default_planning_horizon_days,
       updated_by = EXCLUDED.updated_by,
       version = mfg_control_settings.version + 1,
       updated_at = NOW()
     RETURNING *`,
    [
      organizationId,
      payload.defaultCurrency || 'PKR',
      payload.rawMaterialAccountId,
      payload.wipAccountId,
      payload.finishedGoodsAccountId,
      payload.overheadAbsorptionAccountId || null,
      payload.scrapVarianceAccountId || null,
      payload.requireApprovalBeforeRelease !== false,
      payload.autoReserveOnRelease !== false,
      payload.autoPostGl !== false,
      payload.defaultPlanningHorizonDays || 30,
      updatedBy
    ]
  );
  return domain.serializeControlSettings(rows[0]);
}

async function listWorkCenters(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM mfg_work_centers WHERE organization_id = $1 ORDER BY work_center_code ASC`,
    [organizationId]
  );
  return rows.map(domain.serializeWorkCenter);
}

async function findWorkCenterById(client, organizationId, workCenterId) {
  const { rows } = await client.query(
    `SELECT * FROM mfg_work_centers WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, workCenterId]
  );
  return rows[0] ? domain.serializeWorkCenter(rows[0]) : null;
}

async function createWorkCenter(client, organizationId, payload, createdBy = null) {
  const { rows } = await client.query(
    `INSERT INTO mfg_work_centers (
       organization_id, company_id, branch_id, department_id, warehouse_id, location_id,
       work_center_code, name, work_center_type, capacity_units, shift_hours_per_day,
       currency_code, hourly_rate, setup_minutes_default, status, notes, created_by, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $17)
     RETURNING *`,
    [
      organizationId,
      payload.companyId || null,
      payload.branchId || null,
      payload.departmentId || null,
      payload.warehouseId || null,
      payload.locationId || null,
      payload.workCenterCode,
      payload.name,
      payload.workCenterType || 'ASSEMBLY',
      payload.capacityUnits || '1.0000',
      payload.shiftHoursPerDay || 8,
      payload.currencyCode || 'PKR',
      payload.hourlyRate || '0.0000',
      payload.setupMinutesDefault || 0,
      payload.status || 'ACTIVE',
      payload.notes || null,
      createdBy
    ]
  );
  return domain.serializeWorkCenter(rows[0]);
}

async function listRoutings(client, organizationId, { productId = null } = {}) {
  const params = [organizationId];
  let where = 'WHERE r.organization_id = $1';
  if (productId) {
    params.push(productId);
    where += ` AND r.product_id = $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT r.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM mfg_routings r
     INNER JOIN products p ON p.organization_id = r.organization_id AND p.id = r.product_id
     INNER JOIN units_of_measure u ON u.organization_id = r.organization_id AND u.id = r.uom_id
     ${where}
     ORDER BY r.routing_code ASC`,
    params
  );

  const opsByRouting = new Map();
  if (rows.length > 0) {
    const routingIds = rows.map((r) => r.id);
    const { rows: opRows } = await client.query(
      `SELECT op.*, wc.work_center_code, wc.name AS work_center_name, wc.hourly_rate
       FROM mfg_routing_operations op
       INNER JOIN mfg_work_centers wc ON wc.organization_id = op.organization_id AND wc.id = op.work_center_id
       WHERE op.organization_id = $1 AND op.routing_id = ANY($2::uuid[])
       ORDER BY op.operation_seq ASC`,
      [organizationId, routingIds]
    );
    for (const op of opRows) {
      if (!opsByRouting.has(op.routing_id)) opsByRouting.set(op.routing_id, []);
      opsByRouting.get(op.routing_id).push(op);
    }
  }

  return rows.map((r) => domain.serializeRouting(r, opsByRouting.get(r.id) || []));
}

async function findRoutingById(client, organizationId, routingId) {
  const { rows } = await client.query(
    `SELECT r.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM mfg_routings r
     INNER JOIN products p ON p.organization_id = r.organization_id AND p.id = r.product_id
     INNER JOIN units_of_measure u ON u.organization_id = r.organization_id AND u.id = r.uom_id
     WHERE r.organization_id = $1 AND r.id = $2
     LIMIT 1`,
    [organizationId, routingId]
  );
  if (!rows[0]) return null;
  const { rows: opRows } = await client.query(
    `SELECT op.*, wc.work_center_code, wc.name AS work_center_name, wc.hourly_rate
     FROM mfg_routing_operations op
     INNER JOIN mfg_work_centers wc ON wc.organization_id = op.organization_id AND wc.id = op.work_center_id
     WHERE op.organization_id = $1 AND op.routing_id = $2
     ORDER BY op.operation_seq ASC`,
    [organizationId, routingId]
  );
  return domain.serializeRouting(rows[0], opRows);
}

async function createRouting(client, organizationId, payload, createdBy = null) {
  const { rows } = await client.query(
    `INSERT INTO mfg_routings (
       organization_id, routing_code, name, product_id, uom_id, revision_tag,
       is_default, status, notes, created_by, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     RETURNING *`,
    [
      organizationId,
      payload.routingCode,
      payload.name,
      payload.productId,
      payload.uomId,
      payload.revisionTag || 'R1',
      payload.isDefault !== false,
      payload.status || 'ACTIVE',
      payload.notes || null,
      createdBy
    ]
  );
  const routingId = rows[0].id;
  for (const op of payload.operations || []) {
    await client.query(
      `INSERT INTO mfg_routing_operations (
         organization_id, routing_id, operation_seq, operation_name, work_center_id,
         setup_minutes, run_minutes_per_unit, scrap_allowance_pct, instructions
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        organizationId,
        routingId,
        op.operationSeq,
        op.operationName,
        op.workCenterId,
        op.setupMinutes || 0,
        op.runMinutesPerUnit || '1.0000',
        op.scrapAllowancePct || 0,
        op.instructions || null
      ]
    );
  }
  return findRoutingById(client, organizationId, routingId);
}

module.exports = {
  getControlSettings,
  upsertControlSettings,
  listWorkCenters,
  findWorkCenterById,
  createWorkCenter,
  listRoutings,
  findRoutingById,
  createRouting
};
