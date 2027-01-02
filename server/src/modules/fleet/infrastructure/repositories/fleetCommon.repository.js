'use strict';

async function getNextSequenceValue(client, organizationId, sequenceKey) {
  const res = await client.query(
    `INSERT INTO fleet_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = fleet_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return res.rows[0].last_value;
}

async function generateDocumentNumber(client, organizationId, sequenceKey, prefix) {
  const seq = await getNextSequenceValue(client, organizationId, sequenceKey);
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  const res = await client.query(
    `SELECT * FROM fleet_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3`,
    [organizationId, operationScope, idempotencyKey]
  );
  return res.rows[0] || null;
}

async function insertIdempotencyRecord(
  client,
  { organizationId, operationScope, idempotencyKey, requestHash, responseStatus, responseBody }
) {
  const res = await client.query(
    `INSERT INTO fleet_idempotency_records (
       organization_id, operation_scope, idempotency_key, request_hash, response_status, response_body
     ) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      organizationId,
      operationScope,
      idempotencyKey,
      requestHash,
      responseStatus,
      JSON.stringify(responseBody)
    ]
  );
  return res.rows[0];
}

async function insertAuditEvent(
  client,
  {
    organizationId,
    entityType,
    entityId,
    documentNumber,
    eventType,
    actorUserId,
    summary,
    metadata = {}
  }
) {
  const res = await client.query(
    `INSERT INTO fleet_audit_events (
       organization_id, entity_type, entity_id, document_number, event_type, actor_user_id, summary, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      organizationId,
      entityType,
      entityId,
      documentNumber || null,
      eventType,
      actorUserId || null,
      summary,
      JSON.stringify(metadata || {})
    ]
  );
  return res.rows[0];
}

async function listAuditEvents(client, organizationId, filters = {}) {
  const limit = Math.min(Number(filters.limit || 50), 200);
  const res = await client.query(
    `SELECT a.*, u.full_name AS actor_name
     FROM fleet_audit_events a
     LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.organization_id = $1
     ORDER BY a.sequence_no DESC
     LIMIT $2`,
    [organizationId, limit]
  );
  return res.rows;
}

module.exports = {
  generateDocumentNumber,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertAuditEvent,
  listAuditEvents
};
