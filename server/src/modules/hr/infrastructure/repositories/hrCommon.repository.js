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

async function allocateHrSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO hr_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = hr_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  const seq = Number(rows[0].last_value);
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM hr_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3`,
    [organizationId, operationScope, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(client, data) {
  await client.query(
    `INSERT INTO hr_idempotency_records (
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

async function insertHrAuditEvent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_audit_events (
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

async function listHrAuditEvents(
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
    `SELECT * FROM hr_audit_events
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

async function findDepartmentById(client, organizationId, departmentId) {
  if (!departmentId) return null;
  const { rows } = await client.query(
    `SELECT id, code, name, status FROM departments WHERE organization_id = $1 AND id = $2`,
    [organizationId, departmentId]
  );
  return rows[0] || null;
}

async function listActiveDepartments(client, organizationId) {
  const { rows } = await client.query(
    `SELECT id, code, name, company_id, branch_id, status
     FROM departments
     WHERE organization_id = $1 AND status <> 'ARCHIVED'
     ORDER BY code ASC`,
    [organizationId]
  );
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    companyId: r.company_id,
    branchId: r.branch_id,
    status: r.status
  }));
}

async function findCompanyById(client, organizationId, companyId) {
  if (!companyId) return null;
  const { rows } = await client.query(
    `SELECT id, code, name, status FROM companies WHERE organization_id = $1 AND id = $2`,
    [organizationId, companyId]
  );
  return rows[0] || null;
}

async function findBranchById(client, organizationId, branchId) {
  if (!branchId) return null;
  const { rows } = await client.query(
    `SELECT id, code, name, status FROM branches WHERE organization_id = $1 AND id = $2`,
    [organizationId, branchId]
  );
  return rows[0] || null;
}

async function findDocumentById(client, organizationId, documentId) {
  if (!documentId) return null;
  const { rows } = await client.query(
    `SELECT id, title, original_filename, mime_type FROM documents WHERE organization_id = $1 AND id = $2`,
    [organizationId, documentId]
  );
  return rows[0] || null;
}

async function findOrgMembershipByUserId(client, organizationId, userId) {
  if (!userId) return null;
  const { rows } = await client.query(
    `SELECT id, user_id, status FROM organization_memberships WHERE organization_id = $1 AND user_id = $2`,
    [organizationId, userId]
  );
  return rows[0] || null;
}

module.exports = {
  toDateOnly,
  allocateHrSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertHrAuditEvent,
  listHrAuditEvents,
  findDepartmentById,
  listActiveDepartments,
  findCompanyById,
  findBranchById,
  findDocumentById,
  findOrgMembershipByUserId
};
