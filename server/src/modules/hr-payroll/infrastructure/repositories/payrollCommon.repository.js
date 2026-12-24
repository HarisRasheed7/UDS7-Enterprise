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

async function allocatePayrollSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO hr_payroll_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = hr_payroll_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  const seq = Number(rows[0].last_value);
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM hr_payroll_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3`,
    [organizationId, operationScope, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(client, data) {
  await client.query(
    `INSERT INTO hr_payroll_idempotency_records (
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

async function insertPayrollAuditEvent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_payroll_audit_events (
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

async function listPayrollAuditEvents(client, organizationId, { limit = 50 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const { rows } = await client.query(
    `SELECT * FROM hr_payroll_audit_events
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

async function findEmployeesForPayroll(
  client,
  organizationId,
  { employeeIds = null, includeTerminated = false } = {}
) {
  const params = [organizationId];
  const where = ['e.organization_id = $1', 'e.is_archived = FALSE'];
  if (!includeTerminated) {
    where.push(`e.employment_status IN ('ONBOARDING', 'PROBATION', 'ACTIVE', 'ON_LEAVE')`);
  }
  if (Array.isArray(employeeIds) && employeeIds.length > 0) {
    params.push(employeeIds);
    where.push(`e.id = ANY($${params.length}::uuid[])`);
  }

  const { rows: empRows } = await client.query(
    `SELECT e.id, e.employee_code, e.full_name, e.employment_status,
            e.bank_name, e.bank_account_number, e.bank_iban
     FROM employees e
     WHERE ${where.join(' AND ')}
     ORDER BY e.employee_code ASC`,
    params
  );

  const result = [];
  for (const r of empRows) {
    const { rows: cntRows } = await client.query(
      `SELECT id, contract_number, currency_code, base_salary, allowances_amount, pay_frequency
       FROM employee_contracts_compensations
       WHERE organization_id = $1 AND employee_id = $2 AND status = 'ACTIVE'
       ORDER BY effective_from DESC, created_at DESC
       LIMIT 1`,
      [organizationId, r.id]
    );
    const c = cntRows[0];
    result.push({
      employee: {
        id: r.id,
        employeeCode: r.employee_code,
        fullName: r.full_name,
        employmentStatus: r.employment_status,
        bankName: r.bank_name,
        bankAccountNumber: r.bank_account_number,
        bankIban: r.bank_iban
      },
      contract: c
        ? {
            id: c.id,
            contractNumber: c.contract_number,
            currencyCode: c.currency_code,
            baseSalary: String(c.base_salary),
            allowancesAmount: String(c.allowances_amount),
            payFrequency: c.pay_frequency
          }
        : null
    });
  }
  return result;
}

async function findLockedTimesheetSnapshotLines(client, organizationId, snapshotId) {
  if (!snapshotId) return [];
  const { rows: snapRows } = await client.query(
    `SELECT id, status FROM hr_timesheet_payroll_snapshots WHERE organization_id = $1 AND id = $2`,
    [organizationId, snapshotId]
  );
  if (!snapRows[0]) return null;
  const { rows } = await client.query(
    `SELECT employee_id, worked_days, late_days, regular_hours, overtime_hours,
            paid_leave_days, unpaid_leave_days, holiday_days
     FROM hr_timesheet_snapshot_lines
     WHERE organization_id = $1 AND snapshot_id = $2`,
    [organizationId, snapshotId]
  );
  return rows.map((r) => ({
    employeeId: r.employee_id,
    workedDays: Number(r.worked_days),
    lateDays: Number(r.late_days),
    regularHours: String(r.regular_hours),
    overtimeHours: String(r.overtime_hours),
    paidLeaveDays: String(r.paid_leave_days),
    unpaidLeaveDays: String(r.unpaid_leave_days),
    holidayDays: Number(r.holiday_days)
  }));
}

module.exports = {
  toDateOnly,
  allocatePayrollSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertPayrollAuditEvent,
  listPayrollAuditEvents,
  findGlAccountById,
  findEmployeesForPayroll,
  findLockedTimesheetSnapshotLines
};
