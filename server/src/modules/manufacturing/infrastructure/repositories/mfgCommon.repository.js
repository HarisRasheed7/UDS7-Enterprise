'use strict';

async function allocateMfgSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO mfg_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = mfg_sequence_counters.last_value + 1, updated_at = NOW()
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return `${prefix}-${String(rows[0].last_value).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  const { rows } = await client.query(
    `SELECT operation_scope, idempotency_key, request_hash, response_status, response_body
     FROM mfg_idempotency_records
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
    `INSERT INTO mfg_idempotency_records (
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

async function findGlAccountById(client, organizationId, accountId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, account_code, name, account_type, status
     FROM gl_accounts
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, accountId]
  );
  return rows[0] || null;
}

async function findProductById(client, organizationId, productId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, sku, name, product_type, default_uom_id, standard_cost, currency_code, status, inventory_config
     FROM products
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, productId]
  );
  return rows[0] || null;
}

async function findLocationById(client, organizationId, locationId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, company_id, branch_id, code, name, status
     FROM locations
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, locationId]
  );
  return rows[0] || null;
}

async function findWarehouseById(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, company_id, branch_id, location_id, code, name, status
     FROM warehouses
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, warehouseId]
  );
  return rows[0] || null;
}

async function findUomById(client, organizationId, uomId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, code, name, status
     FROM units_of_measure
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, uomId]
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
    `INSERT INTO mfg_audit_events (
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
     FROM mfg_audit_events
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
  allocateMfgSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  findGlAccountById,
  findProductById,
  findLocationById,
  findWarehouseById,
  findUomById,
  insertAuditEvent,
  listAuditEvents
};
