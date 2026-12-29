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

async function allocateQmSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO qm_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = qm_sequence_counters.last_value + 1, updated_at = NOW()
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return `${prefix}-${String(rows[0].last_value).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  const { rows } = await client.query(
    `SELECT operation_scope, idempotency_key, request_hash, response_status, response_body
     FROM qm_idempotency_records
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
    `INSERT INTO qm_idempotency_records (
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
    `SELECT id, sku, name, product_type, category_id, default_uom_id, tracking_type, status
     FROM products
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, productId]
  );
  return rows[0] || null;
}

async function findProductCategoryById(client, organizationId, categoryId) {
  const { rows } = await client.query(
    `SELECT id, code, name
     FROM product_categories
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, categoryId]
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

async function findLotById(client, organizationId, lotId) {
  const { rows } = await client.query(
    `SELECT id, product_id, batch_number, qc_status, expiry_date
     FROM warehouse_lots
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, lotId]
  );
  return rows[0] || null;
}

async function findLotByProductBatch(client, organizationId, productId, batchNumber) {
  const { rows } = await client.query(
    `SELECT id, product_id, batch_number, qc_status, expiry_date
     FROM warehouse_lots
     WHERE organization_id = $1 AND product_id = $2 AND batch_number = $3
     LIMIT 1`,
    [organizationId, productId, batchNumber]
  );
  return rows[0] || null;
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
    `INSERT INTO qm_audit_events (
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
     FROM qm_audit_events
     WHERE organization_id = $1
       AND ($2::varchar IS NULL OR entity_type = $2::varchar)
       AND ($3::uuid IS NULL OR entity_id = $3::uuid)
     ORDER BY sequence_no DESC
     LIMIT $4`,
    [organizationId, entityType, entityId, safeLimit]
  );
  return rows;
}

async function getQualityMetrics(client, organizationId) {
  const { rows } = await client.query(
    `SELECT
       (SELECT COUNT(*)::int FROM qm_inspection_plans WHERE organization_id = $1 AND status = 'ACTIVE') AS active_plans_count,
       (SELECT COUNT(*)::int FROM qm_quality_inspections WHERE organization_id = $1) AS total_inspections_count,
       (SELECT COUNT(*)::int FROM qm_quality_inspections WHERE organization_id = $1 AND status IN ('DRAFT', 'IN_PROGRESS', 'PENDING_APPROVAL')) AS open_inspections_count,
       (SELECT COUNT(*)::int FROM qm_quality_inspections WHERE organization_id = $1 AND status IN ('PASSED', 'CONDITIONALLY_APPROVED')) AS passed_inspections_count,
       (SELECT COUNT(*)::int FROM qm_quality_inspections WHERE organization_id = $1 AND status = 'FAILED') AS failed_inspections_count,
       (SELECT COUNT(*)::int FROM qm_quality_holds WHERE organization_id = $1 AND status = 'ACTIVE') AS active_holds_count,
       (SELECT COALESCE(SUM(held_qty), 0)::text FROM qm_quality_holds WHERE organization_id = $1 AND status = 'ACTIVE') AS active_held_qty,
       (SELECT COUNT(*)::int FROM qm_nonconformance_reports WHERE organization_id = $1 AND status NOT IN ('CLOSED', 'CANCELLED')) AS open_ncr_count,
       (SELECT COUNT(*)::int FROM qm_nonconformance_reports WHERE organization_id = $1 AND severity = 'CRITICAL' AND status NOT IN ('CLOSED', 'CANCELLED')) AS critical_ncr_count,
       (SELECT COUNT(*)::int FROM qm_corrective_actions WHERE organization_id = $1 AND status IN ('OPEN', 'IN_PROGRESS')) AS open_capa_count`,
    [organizationId]
  );
  return rows[0];
}

module.exports = {
  formatDateColumn,
  allocateQmSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  findCompanyById,
  findBranchById,
  findProductById,
  findProductCategoryById,
  findUomById,
  findLocationById,
  findWarehouseById,
  findLotById,
  findLotByProductBatch,
  insertAuditEvent,
  listAuditEvents,
  getQualityMetrics
};
