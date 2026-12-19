'use strict';

async function allocateSequenceNumber(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO expense_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = expense_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  const seq = Number(rows[0].last_value);
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM expense_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3`,
    [organizationId, operationScope, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(client, data) {
  await client.query(
    `INSERT INTO expense_idempotency_records (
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

async function insertExpenseAuditEvent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO expense_audit_events (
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

async function listExpenseAuditEvents(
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
  params.push(limit);
  const { rows } = await client.query(
    `SELECT * FROM expense_audit_events
     WHERE ${where.join(' AND ')}
     ORDER BY sequence_no DESC
     LIMIT $${params.length}`,
    params
  );
  return rows;
}

async function findGlAccountById(client, organizationId, glAccountId) {
  if (!glAccountId) return null;
  const { rows } = await client.query(
    `SELECT id, account_code, name, account_type, normal_balance, currency_code, status, is_control_account
     FROM gl_accounts
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, glAccountId]
  );
  return rows[0] || null;
}

async function findDocumentById(client, organizationId, documentId) {
  if (!documentId) return null;
  const { rows } = await client.query(
    `SELECT id, original_filename, status
     FROM documents
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, documentId]
  );
  return rows[0] || null;
}

module.exports = {
  allocateSequenceNumber,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertExpenseAuditEvent,
  listExpenseAuditEvents,
  findGlAccountById,
  findDocumentById
};
