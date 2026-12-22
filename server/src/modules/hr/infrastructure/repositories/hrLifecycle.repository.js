'use strict';

const { toDateOnly } = require('./hrCommon.repository');

function mapContract(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    contractNumber: r.contract_number,
    contractType: r.contract_type,
    currencyCode: r.currency_code,
    baseSalary: String(r.base_salary),
    allowancesAmount: String(r.allowances_amount),
    payFrequency: r.pay_frequency,
    effectiveFrom: toDateOnly(r.effective_from),
    effectiveTo: toDateOnly(r.effective_to),
    status: r.status,
    notes: r.notes,
    createdBy: r.created_by,
    approvedBy: r.approved_by,
    createdAt: r.created_at
  };
}

function mapLifecycleEvent(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeName: r.employee_name || null,
    employeeCode: r.employee_code || null,
    eventNumber: r.event_number,
    eventType: r.event_type,
    effectiveDate: toDateOnly(r.effective_date),
    targetDepartmentId: r.target_department_id,
    targetPositionId: r.target_position_id,
    targetManagerEmployeeId: r.target_manager_employee_id,
    targetEmploymentStatus: r.target_employment_status,
    newBaseSalary: r.new_base_salary !== null ? String(r.new_base_salary) : null,
    newAllowancesAmount: r.new_allowances_amount !== null ? String(r.new_allowances_amount) : null,
    currencyCode: r.currency_code,
    reason: r.reason,
    status: r.status,
    idempotencyKey: r.idempotency_key,
    createdBy: r.created_by,
    submittedBy: r.submitted_by,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    appliedAt: r.applied_at,
    rejectionReason: r.rejection_reason,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

async function listEmployeeContracts(client, organizationId, employeeId = null) {
  const params = [organizationId];
  let filter = '';
  if (employeeId) {
    params.push(employeeId);
    filter = ' AND employee_id = $2';
  }
  const { rows } = await client.query(
    `SELECT * FROM employee_contracts_compensations
     WHERE organization_id = $1${filter}
     ORDER BY effective_from DESC, created_at DESC`,
    params
  );
  return rows.map(mapContract);
}

async function insertEmployeeContract(client, data) {
  await client.query(
    `UPDATE employee_contracts_compensations
     SET status = 'SUPERSEDED',
         effective_to = COALESCE(effective_to, ($3::date - INTERVAL '1 day')::date)
     WHERE organization_id = $1
       AND employee_id = $2
       AND status = 'ACTIVE'
       AND effective_from <= $3::date`,
    [data.organizationId, data.employeeId, data.effectiveFrom]
  );

  const { rows } = await client.query(
    `INSERT INTO employee_contracts_compensations (
       organization_id, employee_id, contract_number, contract_type,
       currency_code, base_salary, allowances_amount, pay_frequency,
       effective_from, effective_to, status, notes, created_by, approved_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ACTIVE', $11, $12, $13)
     RETURNING *`,
    [
      data.organizationId,
      data.employeeId,
      data.contractNumber,
      data.contractType || 'PERMANENT',
      data.currencyCode || 'PKR',
      data.baseSalary,
      data.allowancesAmount || '0.0000',
      data.payFrequency || 'MONTHLY',
      data.effectiveFrom,
      data.effectiveTo || null,
      data.notes || null,
      data.actorUserId || null,
      data.approvedBy || null
    ]
  );
  return mapContract(rows[0]);
}

async function listLifecycleEvents(
  client,
  organizationId,
  { employeeId = null, status = null } = {}
) {
  const params = [organizationId];
  const where = ['ev.organization_id = $1'];
  if (employeeId) {
    params.push(employeeId);
    where.push(`ev.employee_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`ev.status = $${params.length}`);
  }
  const { rows } = await client.query(
    `SELECT ev.*, e.full_name AS employee_name, e.employee_code
     FROM employee_lifecycle_events ev
     JOIN employees e ON e.organization_id = ev.organization_id AND e.id = ev.employee_id
     WHERE ${where.join(' AND ')}
     ORDER BY ev.effective_date DESC, ev.created_at DESC`,
    params
  );
  return rows.map(mapLifecycleEvent);
}

async function findLifecycleEventById(client, organizationId, id) {
  if (!id) return null;
  const { rows } = await client.query(
    `SELECT ev.*, e.full_name AS employee_name, e.employee_code
     FROM employee_lifecycle_events ev
     JOIN employees e ON e.organization_id = ev.organization_id AND e.id = ev.employee_id
     WHERE ev.organization_id = $1 AND ev.id = $2`,
    [organizationId, id]
  );
  return mapLifecycleEvent(rows[0]);
}

async function insertLifecycleEvent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO employee_lifecycle_events (
       organization_id, employee_id, event_number, event_type, effective_date,
       target_department_id, target_position_id, target_manager_employee_id,
       target_employment_status, new_base_salary, new_allowances_amount,
       currency_code, reason, status, idempotency_key, created_by, submitted_by
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8,
       $9, $10, $11,
       $12, $13, $14, $15, $16, $17
     ) RETURNING id`,
    [
      data.organizationId,
      data.employeeId,
      data.eventNumber,
      data.eventType,
      data.effectiveDate,
      data.targetDepartmentId || null,
      data.targetPositionId || null,
      data.targetManagerEmployeeId || null,
      data.targetEmploymentStatus || null,
      data.newBaseSalary ?? null,
      data.newAllowancesAmount ?? null,
      data.currencyCode || 'PKR',
      data.reason,
      data.status || 'SUBMITTED',
      data.idempotencyKey || null,
      data.actorUserId || null,
      data.status === 'SUBMITTED' ? data.actorUserId || null : null
    ]
  );
  return findLifecycleEventById(client, data.organizationId, rows[0].id);
}

async function markLifecycleEventApplied(client, organizationId, id, actorUserId) {
  await client.query(
    `UPDATE employee_lifecycle_events
     SET status = 'APPLIED',
         approved_by = $3,
         approved_at = NOW(),
         applied_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, id, actorUserId]
  );
  return findLifecycleEventById(client, organizationId, id);
}

async function markLifecycleEventRejected(client, organizationId, id, { actorUserId, reason }) {
  await client.query(
    `UPDATE employee_lifecycle_events
     SET status = 'REJECTED',
         approved_by = $3,
         approved_at = NOW(),
         rejection_reason = $4,
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, id, actorUserId, reason || 'Rejected']
  );
  return findLifecycleEventById(client, organizationId, id);
}

module.exports = {
  listEmployeeContracts,
  insertEmployeeContract,
  listLifecycleEvents,
  findLifecycleEventById,
  insertLifecycleEvent,
  markLifecycleEventApplied,
  markLifecycleEventRejected
};
