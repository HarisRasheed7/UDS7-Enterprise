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

async function allocateTimeSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO hr_time_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = hr_time_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  const seq = Number(rows[0].last_value);
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM hr_time_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3`,
    [organizationId, operationScope, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(client, data) {
  await client.query(
    `INSERT INTO hr_time_idempotency_records (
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

async function insertTimeAuditEvent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_time_audit_events (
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

async function listTimeAuditEvents(client, organizationId, { limit = 50 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const { rows } = await client.query(
    `SELECT * FROM hr_time_audit_events
     WHERE organization_id = $1
     ORDER BY sequence_no DESC
     LIMIT $2`,
    [organizationId, safeLimit]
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

async function findEmployeeBasicById(client, organizationId, employeeId) {
  if (!employeeId) return null;
  const { rows } = await client.query(
    `SELECT id, employee_code, full_name, employment_status, is_archived
     FROM employees
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, employeeId]
  );
  if (!rows[0]) return null;
  return {
    id: rows[0].id,
    employeeCode: rows[0].employee_code,
    fullName: rows[0].full_name,
    employmentStatus: rows[0].employment_status,
    isArchived: Boolean(rows[0].is_archived)
  };
}

async function findBranchById(client, organizationId, branchId) {
  if (!branchId) return null;
  const { rows } = await client.query(
    `SELECT id, code, name FROM branches WHERE organization_id = $1 AND id = $2`,
    [organizationId, branchId]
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

module.exports = {
  toDateOnly,
  allocateTimeSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertTimeAuditEvent,
  listTimeAuditEvents,
  findEmployeeBasicById,
  findBranchById,
  findDocumentById
};
