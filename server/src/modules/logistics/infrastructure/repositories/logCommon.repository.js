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

async function allocateLogSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO log_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = log_sequence_counters.last_value + 1, updated_at = NOW()
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return `${prefix}-${String(rows[0].last_value).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  const { rows } = await client.query(
    `SELECT operation_scope, idempotency_key, request_hash, response_status, response_body
     FROM log_idempotency_records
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
    `INSERT INTO log_idempotency_records (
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
    `SELECT id, code, name, base_currency, status FROM companies WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, companyId]
  );
  return rows[0] || null;
}

async function findLocationById(client, organizationId, locationId) {
  const { rows } = await client.query(
    `SELECT id, company_id, branch_id, code, name, status FROM locations WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, locationId]
  );
  return rows[0] || null;
}

async function findWarehouseById(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT id, location_id, code, name, status FROM warehouses WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, warehouseId]
  );
  return rows[0] || null;
}

async function findSalesOrderSummary(client, organizationId, salesOrderId) {
  const { rows } = await client.query(
    `SELECT id, order_number, company_id, branch_id, customer_id, source_location_id, source_warehouse_id, status
     FROM sales_orders WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, salesOrderId]
  );
  return rows[0] || null;
}

async function findSalesDeliveryLines(client, organizationId, deliveryId) {
  const { rows } = await client.query(
    `SELECT id, sales_order_line_id, product_id, uom_id, delivered_qty, returned_qty
     FROM sales_delivery_lines WHERE organization_id = $1 AND delivery_id = $2
     ORDER BY line_number ASC`,
    [organizationId, deliveryId]
  );
  return rows;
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
    `INSERT INTO log_audit_events (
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
     FROM log_audit_events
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
  allocateLogSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  findCompanyById,
  findLocationById,
  findWarehouseById,
  findSalesOrderSummary,
  findSalesDeliveryLines,
  insertAuditEvent,
  listAuditEvents
};
