'use strict';

const domain = require('../../domain');

async function allocatePpSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO pp_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = pp_sequence_counters.last_value + 1, updated_at = NOW()
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return `${prefix}-${String(rows[0].last_value).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  const { rows } = await client.query(
    `SELECT operation_scope, idempotency_key, request_hash, response_status, response_body
     FROM pp_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3
     LIMIT 1`,
    [organizationId, operationScope, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(
  client,
  { organizationId, operationScope, idempotencyKey, requestHash, responseStatus, responseBody }
) {
  await client.query(
    `INSERT INTO pp_idempotency_records (
       organization_id, operation_scope, idempotency_key, request_hash, response_status, response_body
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      organizationId,
      operationScope,
      idempotencyKey,
      requestHash,
      responseStatus,
      JSON.stringify(responseBody)
    ]
  );
}

async function findProductById(client, organizationId, productId) {
  const { rows } = await client.query(
    `SELECT id, sku, name, product_type, default_uom_id, standard_cost, currency_code, status
     FROM products
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, productId]
  );
  return rows[0] || null;
}

async function findLocationById(client, organizationId, locationId) {
  const { rows } = await client.query(
    `SELECT id, company_id, branch_id, code, name, status
     FROM locations
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, locationId]
  );
  return rows[0] || null;
}

async function findWorkCenterById(client, organizationId, workCenterId) {
  const { rows } = await client.query(
    `SELECT * FROM mfg_work_centers WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, workCenterId]
  );
  return rows[0] || null;
}

async function loadWorkCentersMap(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM mfg_work_centers WHERE organization_id = $1 AND status = 'ACTIVE'`,
    [organizationId]
  );
  const map = new Map();
  for (const r of rows) {
    map.set(r.id, {
      id: r.id,
      workCenterCode: r.work_center_code,
      name: r.name,
      capacityUnits: r.capacity_units,
      shiftHoursPerDay: r.shift_hours_per_day,
      hourlyRate: r.hourly_rate
    });
  }
  return map;
}

async function loadActiveRoutingsByProductMap(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM mfg_routings
     WHERE organization_id = $1 AND status = 'ACTIVE'
     ORDER BY is_default DESC, created_at DESC`,
    [organizationId]
  );
  const map = new Map();
  if (rows.length === 0) return map;

  const { rows: opRows } = await client.query(
    `SELECT * FROM mfg_routing_operations
     WHERE organization_id = $1
     ORDER BY operation_seq ASC`,
    [organizationId]
  );
  const opsByRouting = new Map();
  for (const op of opRows) {
    if (!opsByRouting.has(op.routing_id)) opsByRouting.set(op.routing_id, []);
    opsByRouting.get(op.routing_id).push({
      operationSeq: Number(op.operation_seq),
      operationName: op.operation_name,
      workCenterId: op.work_center_id,
      setupMinutes: Number(op.setup_minutes || 0),
      runMinutesPerUnit: op.run_minutes_per_unit
    });
  }

  for (const r of rows) {
    if (!map.has(r.product_id)) {
      map.set(r.product_id, {
        id: r.id,
        routingCode: r.routing_code,
        productId: r.product_id,
        operations: opsByRouting.get(r.id) || []
      });
    }
  }
  return map;
}

async function loadCommittedMoLoads(client, organizationId) {
  const { rows } = await client.query(
    `SELECT op.work_center_id,
            op.operation_seq,
            COALESCE(mo.planned_start_date, CURRENT_DATE) AS target_date,
            GREATEST(0, op.planned_setup_minutes + op.planned_run_minutes - op.actual_minutes)::numeric(12, 4) AS remaining_minutes
     FROM mfg_order_operations op
     INNER JOIN mfg_production_orders mo
       ON mo.organization_id = op.organization_id AND mo.id = op.production_order_id
     WHERE op.organization_id = $1
       AND mo.status IN ('RELEASED', 'IN_PROGRESS')
       AND op.status IN ('PENDING', 'IN_PROGRESS', 'REWORK_REQUIRED')`,
    [organizationId]
  );
  return rows.map((r) => ({
    workCenterId: r.work_center_id,
    operationSeq: Number(r.operation_seq),
    targetDate: domain.formatDateColumn(r.target_date),
    remainingMinutes: r.remaining_minutes
  }));
}

async function loadBalancesByProductMap(client, organizationId) {
  const { rows } = await client.query(
    `SELECT product_id,
            COALESCE(SUM(on_hand_qty), 0)::numeric(20, 4) AS on_hand_qty,
            COALESCE(SUM(reserved_qty), 0)::numeric(20, 4) AS reserved_qty
     FROM inventory_stock_balances
     WHERE organization_id = $1
     GROUP BY product_id`,
    [organizationId]
  );
  const map = new Map();
  for (const r of rows) {
    map.set(r.product_id, {
      onHandQty: r.on_hand_qty,
      reservedQty: r.reserved_qty
    });
  }
  return map;
}

async function loadBomComponentsByRevisionMap(client, organizationId, revisionIds = []) {
  if (!revisionIds || revisionIds.length === 0) return new Map();
  const { rows } = await client.query(
    `SELECT bl.bom_revision_id,
            bl.component_product_id,
            cp.sku AS component_sku,
            cp.standard_cost AS unit_cost,
            (bl.quantity / NULLIF(bh.base_quantity, 0)) * (1 + bl.scrap_factor_pct / 100.0) AS qty_per_base
     FROM bom_lines bl
     INNER JOIN bom_revisions br ON br.organization_id = bl.organization_id AND br.id = bl.bom_revision_id
     INNER JOIN bom_headers bh ON bh.organization_id = br.organization_id AND bh.id = br.bom_header_id
     INNER JOIN products cp ON cp.organization_id = bl.organization_id AND cp.id = bl.component_product_id
     WHERE bl.organization_id = $1 AND bl.bom_revision_id = ANY($2::uuid[])`,
    [organizationId, revisionIds]
  );
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.bom_revision_id)) map.set(r.bom_revision_id, []);
    map.get(r.bom_revision_id).push({
      componentProductId: r.component_product_id,
      componentSku: r.component_sku,
      unitCost: r.unit_cost,
      quantityPerBase: String(r.qty_per_base || '0')
    });
  }
  return map;
}

async function loadOpenSalesOrderDemands(client, organizationId, horizonEnd) {
  const { rows } = await client.query(
    `SELECT sol.product_id,
            p.sku AS product_sku,
            p.standard_cost AS unit_cost,
            sol.uom_id,
            so.source_location_id AS location_id,
            GREATEST(0, sol.ordered_qty - sol.delivered_qty - sol.cancelled_qty)::numeric(20, 4) AS required_qty,
            COALESCE(so.requested_delivery_date, $2::date) AS required_date,
            bh.active_revision_id AS bom_revision_id
     FROM sales_order_lines sol
     INNER JOIN sales_orders so
       ON so.organization_id = sol.organization_id AND so.id = sol.sales_order_id
     INNER JOIN products p
       ON p.organization_id = sol.organization_id AND p.id = sol.product_id
     LEFT JOIN bom_headers bh
       ON bh.organization_id = sol.organization_id
       AND bh.product_id = sol.product_id
       AND bh.status = 'ACTIVE'
       AND bh.is_default = TRUE
     WHERE sol.organization_id = $1
       AND so.status IN ('CONFIRMED', 'PARTIALLY_FULFILLED')
       AND GREATEST(0, sol.ordered_qty - sol.delivered_qty - sol.cancelled_qty) > 0
       AND (so.requested_delivery_date IS NULL OR so.requested_delivery_date <= $2::date)
       AND (bh.active_revision_id IS NOT NULL OR EXISTS (
         SELECT 1 FROM mfg_routings mr
         WHERE mr.organization_id = sol.organization_id AND mr.product_id = sol.product_id AND mr.status = 'ACTIVE'
       ))`,
    [organizationId, horizonEnd]
  );
  return rows.map((r) => ({
    demandPlanId: null,
    productId: r.product_id,
    productSku: r.product_sku,
    unitCost: r.unit_cost,
    uomId: r.uom_id,
    locationId: r.location_id,
    bomRevisionId: r.bom_revision_id || null,
    requiredQty: r.required_qty,
    requiredDate: domain.formatDateColumn(r.required_date),
    priority: 'HIGH',
    currencyCode: 'PKR'
  }));
}

async function insertAuditEvent(
  client,
  {
    organizationId,
    entityType,
    entityId,
    documentNumber = null,
    eventType,
    actorUserId = null,
    summary,
    metadata = {}
  }
) {
  const { rows } = await client.query(
    `INSERT INTO pp_audit_events (
       organization_id, entity_type, entity_id, document_number, event_type, actor_user_id, summary, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING id, sequence_no, entity_type, entity_id, document_number, event_type, actor_user_id, summary, metadata, occurred_at`,
    [
      organizationId,
      entityType,
      entityId,
      documentNumber,
      eventType,
      actorUserId,
      summary,
      JSON.stringify(metadata || {})
    ]
  );
  return rows[0];
}

async function listAuditEvents(
  client,
  organizationId,
  { entityType = null, entityId = null } = {}
) {
  const params = [organizationId];
  let where = 'WHERE organization_id = $1';
  if (entityType) {
    params.push(entityType);
    where += ` AND entity_type = $${params.length}`;
  }
  if (entityId) {
    params.push(entityId);
    where += ` AND entity_id = $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT id, sequence_no, entity_type, entity_id, document_number, event_type, actor_user_id, summary, metadata, occurred_at
     FROM pp_audit_events
     ${where}
     ORDER BY sequence_no DESC
     LIMIT 200`,
    params
  );
  return rows.map((r) => ({
    id: r.id,
    sequenceNo: Number(r.sequence_no),
    entityType: r.entity_type,
    entityId: r.entity_id,
    documentNumber: r.document_number,
    eventType: r.event_type,
    actorUserId: r.actor_user_id,
    summary: r.summary,
    metadata: r.metadata,
    occurredAt: r.occurred_at
  }));
}

module.exports = {
  allocatePpSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  findProductById,
  findLocationById,
  findWorkCenterById,
  loadWorkCentersMap,
  loadActiveRoutingsByProductMap,
  loadCommittedMoLoads,
  loadBalancesByProductMap,
  loadBomComponentsByRevisionMap,
  loadOpenSalesOrderDemands,
  insertAuditEvent,
  listAuditEvents
};
