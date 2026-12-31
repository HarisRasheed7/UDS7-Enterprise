'use strict';

function formatDateColumn(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') return val.slice(0, 10);
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const yyyy = String(val.getFullYear());
    const mm = String(val.getMonth() + 1).padStart(2, '0');
    const dd = String(val.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return String(val).slice(0, 10);
}

async function allocateScmSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO scm_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = scm_sequence_counters.last_value + 1, updated_at = NOW()
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return `${prefix}-${String(rows[0].last_value).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  const { rows } = await client.query(
    `SELECT operation_scope, idempotency_key, request_hash, response_status, response_body
     FROM scm_idempotency_records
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
    `INSERT INTO scm_idempotency_records (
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

async function findCompanyById(client, organizationId, companyId) {
  const { rows } = await client.query(
    `SELECT id, code, name, base_currency, status
     FROM companies
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, companyId]
  );
  return rows[0] || null;
}

async function findBranchById(client, organizationId, branchId) {
  const { rows } = await client.query(
    `SELECT id, company_id, code, name, status
     FROM branches
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, branchId]
  );
  return rows[0] || null;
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

async function findUomById(client, organizationId, uomId) {
  const { rows } = await client.query(
    `SELECT id, code, name
     FROM units_of_measure
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, uomId]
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

async function findWarehouseById(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT id, location_id, code, name, status
     FROM warehouses
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, warehouseId]
  );
  return rows[0] || null;
}

async function findSupplierById(client, organizationId, supplierId) {
  const { rows } = await client.query(
    `SELECT id, supplier_code, name, lead_time_days, status
     FROM suppliers
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, supplierId]
  );
  return rows[0] || null;
}

async function loadDemandSupplyMap(
  client,
  organizationId,
  { includeOpenSalesDemand = true, includeManufacturingDemand = true } = {}
) {
  const map = new Map();
  const ensure = (productId, locationId) => {
    const key = `${productId}|${locationId}`;
    if (!map.has(key)) {
      map.set(key, {
        onHandQty: '0.0000',
        reservedQty: '0.0000',
        incomingPoQty: '0.0000',
        openDemandQty: '0.0000',
        inventoryValuePkr: '0.0000',
        openPoValuePkr: '0.0000'
      });
    }
    return map.get(key);
  };

  // 1. Authoritative Inventory Balances
  const { rows: invRows } = await client.query(
    `SELECT product_id, location_id,
            COALESCE(SUM(on_hand_qty), 0)::text AS on_hand_qty,
            COALESCE(SUM(reserved_qty), 0)::text AS reserved_qty,
            COALESCE(SUM(on_hand_qty * valuation_cost), 0)::text AS inv_value
     FROM inventory_stock_balances
     WHERE organization_id = $1
     GROUP BY product_id, location_id`,
    [organizationId]
  );
  for (const r of invRows) {
    const entry = ensure(r.product_id, r.location_id);
    entry.onHandQty = r.on_hand_qty;
    entry.reservedQty = r.reserved_qty;
    entry.inventoryValuePkr = r.inv_value;
  }

  // 2. Authoritative Incoming Purchase Orders
  const { rows: poRows } = await client.query(
    `SELECT pol.product_id,
            po.destination_location_id AS location_id,
            COALESCE(SUM(GREATEST(0, pol.ordered_qty - pol.received_qty - pol.cancelled_qty)), 0)::text AS incoming_qty,
            COALESCE(SUM(GREATEST(0, pol.ordered_qty - pol.received_qty - pol.cancelled_qty) * pol.unit_price), 0)::text AS incoming_val
     FROM purchase_order_lines pol
     INNER JOIN purchase_orders po
       ON po.organization_id = pol.organization_id AND po.id = pol.purchase_order_id
     WHERE po.organization_id = $1
       AND po.status IN ('APPROVED', 'PARTIALLY_RECEIVED')
     GROUP BY pol.product_id, po.destination_location_id`,
    [organizationId]
  );
  for (const r of poRows) {
    const entry = ensure(r.product_id, r.location_id);
    entry.incomingPoQty = r.incoming_qty;
    entry.openPoValuePkr = r.incoming_val;
  }

  // 3. Authoritative Open Sales Orders Demand (excluding quantity already reflected in reserved_qty)
  if (includeOpenSalesDemand) {
    const { rows: soRows } = await client.query(
      `SELECT sol.product_id,
              so.source_location_id AS location_id,
              COALESCE(SUM(GREATEST(0, (sol.ordered_qty - sol.delivered_qty - sol.cancelled_qty) - GREATEST(0, sol.reserved_qty))), 0)::text AS open_so_qty
       FROM sales_order_lines sol
       INNER JOIN sales_orders so
         ON so.organization_id = sol.organization_id AND so.id = sol.sales_order_id
       WHERE so.organization_id = $1
         AND so.status IN ('CONFIRMED', 'PARTIALLY_FULFILLED')
       GROUP BY sol.product_id, so.source_location_id`,
      [organizationId]
    );
    for (const r of soRows) {
      const entry = ensure(r.product_id, r.location_id);
      entry.openDemandQty = String(Number(entry.openDemandQty) + Number(r.open_so_qty));
    }
  }

  // 4. Authoritative Manufacturing Component Demand (excluding already reserved/issued qty)
  if (includeManufacturingDemand) {
    const { rows: mfgRows } = await client.query(
      `SELECT m.component_product_id AS product_id,
              mo.source_location_id AS location_id,
              COALESCE(SUM(GREATEST(0, (m.planned_qty - m.issued_qty) - GREATEST(0, m.reserved_qty))), 0)::text AS open_mfg_qty
       FROM mfg_order_material_lines m
       INNER JOIN mfg_production_orders mo
         ON mo.organization_id = m.organization_id AND mo.id = m.production_order_id
       WHERE mo.organization_id = $1
         AND mo.status IN ('APPROVED', 'RELEASED', 'IN_PROGRESS')
       GROUP BY m.component_product_id, mo.source_location_id`,
      [organizationId]
    );
    for (const r of mfgRows) {
      const entry = ensure(r.product_id, r.location_id);
      entry.openDemandQty = String(Number(entry.openDemandQty) + Number(r.open_mfg_qty));
    }
  }

  return map;
}

async function loadSupplierPerformanceStats(
  client,
  organizationId,
  { supplierId, periodStart, periodEnd }
) {
  const { rows: poStatsRows } = await client.query(
    `SELECT COUNT(DISTINCT po.id)::int AS total_po_count,
            COALESCE(SUM(pol.ordered_qty), 0)::text AS total_ordered_qty,
            COALESCE(SUM(pol.received_qty), 0)::text AS total_received_qty,
            COALESCE(SUM(po.total_amount), 0)::text AS total_spend_pkr
     FROM purchase_orders po
     LEFT JOIN purchase_order_lines pol
       ON pol.organization_id = po.organization_id AND pol.purchase_order_id = po.id
     WHERE po.organization_id = $1
       AND po.supplier_id = $2
       AND po.order_date BETWEEN $3::date AND $4::date
       AND po.status NOT IN ('DRAFT', 'CANCELLED', 'REJECTED')`,
    [organizationId, supplierId, periodStart, periodEnd]
  );

  const { rows: rcptRows } = await client.query(
    `SELECT COUNT(*)::int AS total_receipt_count,
            COALESCE(SUM(CASE WHEN po.expected_delivery_date IS NULL OR gr.receipt_date <= po.expected_delivery_date THEN 1 ELSE 0 END), 0)::int AS on_time_count,
            COALESCE(AVG(GREATEST(0, gr.receipt_date - po.order_date)), 0)::text AS avg_lead_time_days
     FROM goods_receipts gr
     INNER JOIN purchase_orders po
       ON po.organization_id = gr.organization_id AND po.id = gr.purchase_order_id
     WHERE gr.organization_id = $1
       AND gr.supplier_id = $2
       AND gr.receipt_date BETWEEN $3::date AND $4::date
       AND gr.status <> 'CANCELLED'`,
    [organizationId, supplierId, periodStart, periodEnd]
  );

  const { rows: qmRows } = await client.query(
    `SELECT COUNT(*)::int AS total_quality_count,
            COALESCE(SUM(CASE WHEN qi.status IN ('PASSED', 'CONDITIONALLY_APPROVED') THEN 1 ELSE 0 END), 0)::int AS passed_quality_count
     FROM qm_quality_inspections qi
     INNER JOIN goods_receipts gr
       ON gr.organization_id = qi.organization_id
      AND (qi.source_id = gr.id OR qi.source_reference = gr.receipt_number)
     WHERE qi.organization_id = $1
       AND qi.source_type = 'PURCHASE_RECEIPT'
       AND gr.supplier_id = $2`,
    [organizationId, supplierId]
  );

  return {
    totalPoCount: poStatsRows[0]?.total_po_count || 0,
    totalOrderedQty: poStatsRows[0]?.total_ordered_qty || '0',
    totalReceivedQty: poStatsRows[0]?.total_received_qty || '0',
    totalSpendPkr: poStatsRows[0]?.total_spend_pkr || '0',
    totalReceiptCount: rcptRows[0]?.total_receipt_count || 0,
    onTimeCount: rcptRows[0]?.on_time_count || 0,
    avgLeadTimeDays: rcptRows[0]?.avg_lead_time_days || '0',
    totalQualityCount: qmRows[0]?.total_quality_count || 0,
    passedQualityCount: qmRows[0]?.passed_quality_count || 0
  };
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
    `INSERT INTO scm_audit_events (
       organization_id, entity_type, entity_id, document_number, event_type, actor_user_id, summary, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING id, sequence_no, entity_type, entity_id, document_number, event_type,
               actor_user_id, summary, metadata, occurred_at`,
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
  { entityType = null, entityId = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 300);
  const { rows } = await client.query(
    `SELECT id, sequence_no, entity_type, entity_id, document_number, event_type,
            actor_user_id, summary, metadata, occurred_at
     FROM scm_audit_events
     WHERE organization_id = $1
       AND ($2::varchar IS NULL OR entity_type = $2::varchar)
       AND ($3::uuid IS NULL OR entity_id = $3::uuid)
     ORDER BY sequence_no DESC
     LIMIT $4`,
    [organizationId, entityType, entityId, safeLimit]
  );
  return rows;
}

module.exports = {
  formatDateColumn,
  allocateScmSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  findCompanyById,
  findBranchById,
  findProductById,
  findUomById,
  findLocationById,
  findWarehouseById,
  findSupplierById,
  loadDemandSupplyMap,
  loadSupplierPerformanceStats,
  insertAuditEvent,
  listAuditEvents
};
