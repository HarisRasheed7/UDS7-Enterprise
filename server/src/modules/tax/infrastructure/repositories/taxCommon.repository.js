'use strict';

function toDateOnly(val) {
  if (!val) return null;
  if (typeof val === 'string') return val.slice(0, 10);
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

async function allocateTaxSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO tax_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = tax_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  const seq = Number(rows[0].last_value);
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM tax_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3`,
    [organizationId, operationScope, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(client, data) {
  await client.query(
    `INSERT INTO tax_idempotency_records (
       organization_id, operation_scope, idempotency_key,
       request_hash, response_status, response_body
     ) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (organization_id, operation_scope, idempotency_key) DO NOTHING`,
    [
      data.organizationId,
      data.operationScope,
      data.idempotencyKey,
      data.requestHash,
      data.responseStatus || 200,
      JSON.stringify(data.responseBody)
    ]
  );
}

async function insertTaxAuditEvent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO tax_audit_events (
       organization_id, entity_type, entity_id, document_number,
       event_type, actor_user_id, summary, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      data.organizationId,
      data.entityType,
      data.entityId,
      data.documentNumber || null,
      data.eventType,
      data.actorUserId || null,
      data.summary,
      JSON.stringify(data.metadata || {})
    ]
  );
  return rows[0];
}

async function listTaxAuditEvents(
  client,
  organizationId,
  { entityType = null, entityId = null, limit = 50 } = {}
) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (entityType) {
    params.push(entityType);
    where.push(`entity_type = $${params.length}`);
  }
  if (entityId) {
    params.push(entityId);
    where.push(`entity_id = $${params.length}`);
  }
  params.push(Math.min(Math.max(Number(limit) || 50, 1), 200));

  const { rows } = await client.query(
    `SELECT * FROM tax_audit_events
     WHERE ${where.join(' AND ')}
     ORDER BY sequence_no DESC
     LIMIT $${params.length}`,
    params
  );

  return rows.map((r) => ({
    id: r.id,
    organizationId: r.organization_id,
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

async function findGlAccountById(client, organizationId, accountId) {
  if (!accountId) return null;
  const { rows } = await client.query(
    `SELECT id, account_code, name, account_type, normal_balance, currency_code, status
     FROM gl_accounts
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, accountId]
  );
  return rows[0] || null;
}

async function findTaxProfileById(client, organizationId, profileId) {
  if (!profileId) return null;
  const { rows } = await client.query(
    `SELECT id, code, name, rate_percent, status
     FROM tax_profiles
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, profileId]
  );
  return rows[0] || null;
}

async function findDocumentById(client, organizationId, documentId) {
  if (!documentId) return null;
  const { rows } = await client.query(
    `SELECT id, title FROM documents WHERE organization_id = $1 AND id = $2`,
    [organizationId, documentId]
  );
  return rows[0] || null;
}

async function findCustomerById(client, organizationId, customerId) {
  if (!customerId) return null;
  const { rows } = await client.query(
    `SELECT id, customer_code, name FROM customers WHERE organization_id = $1 AND id = $2`,
    [organizationId, customerId]
  );
  return rows[0] || null;
}

async function findSupplierById(client, organizationId, supplierId) {
  if (!supplierId) return null;
  const { rows } = await client.query(
    `SELECT id, supplier_code, name FROM suppliers WHERE organization_id = $1 AND id = $2`,
    [organizationId, supplierId]
  );
  return rows[0] || null;
}

async function findProductById(client, organizationId, productId) {
  if (!productId) return null;
  const { rows } = await client.query(
    `SELECT id, sku, name FROM products WHERE organization_id = $1 AND id = $2`,
    [organizationId, productId]
  );
  return rows[0] || null;
}

module.exports = {
  toDateOnly,
  allocateTaxSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertTaxAuditEvent,
  listTaxAuditEvents,
  findGlAccountById,
  findTaxProfileById,
  findDocumentById,
  findCustomerById,
  findSupplierById,
  findProductById
};
