'use strict';

const { toDateOnly } = require('./timeCommon.repository');

function mapLeaveType(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    leaveCode: r.leave_code,
    name: r.name,
    isPaid: Boolean(r.is_paid),
    accrualDaysPerYear: String(r.accrual_days_per_year),
    maxCarryoverDays: String(r.max_carryover_days),
    requiresApproval: Boolean(r.requires_approval),
    allowNegativeBalance: Boolean(r.allow_negative_balance),
    isActive: Boolean(r.is_active),
    createdAt: r.created_at
  };
}

function mapLeaveBalance(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeName: r.employee_name || null,
    employeeCode: r.employee_code || null,
    leaveTypeId: r.leave_type_id,
    leaveCode: r.leave_code || null,
    leaveTypeName: r.leave_type_name || null,
    leaveYear: Number(r.leave_year),
    allocatedDays: String(r.allocated_days),
    carriedOverDays: String(r.carried_over_days),
    usedDays: String(r.used_days),
    pendingDays: String(r.pending_days),
    updatedAt: r.updated_at
  };
}

function mapLeaveRequest(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeName: r.employee_name || null,
    employeeCode: r.employee_code || null,
    leaveTypeId: r.leave_type_id,
    leaveCode: r.leave_code || null,
    isPaid: r.is_paid !== undefined ? Boolean(r.is_paid) : true,
    requestNumber: r.request_number,
    startDate: toDateOnly(r.start_date),
    endDate: toDateOnly(r.end_date),
    totalDays: String(r.total_days),
    isHalfDay: Boolean(r.is_half_day),
    reason: r.reason,
    documentId: r.document_id,
    status: r.status,
    idempotencyKey: r.idempotency_key,
    createdBy: r.created_by,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    rejectionReason: r.rejection_reason,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapSnapshot(r, lines = undefined) {
  if (!r) return null;
  const out = {
    id: r.id,
    organizationId: r.organization_id,
    snapshotNumber: r.snapshot_number,
    periodStart: toDateOnly(r.period_start),
    periodEnd: toDateOnly(r.period_end),
    status: r.status,
    totalEmployees: Number(r.total_employees),
    totalRegularHours: String(r.total_regular_hours),
    totalOvertimeHours: String(r.total_overtime_hours),
    totalPaidLeaveDays: String(r.total_paid_leave_days),
    totalUnpaidLeaveDays: String(r.total_unpaid_leave_days),
    notes: r.notes,
    lockedBy: r.locked_by,
    lockedAt: r.locked_at
  };
  if (lines !== undefined) out.lines = lines;
  return out;
}

async function listLeaveTypes(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_leave_types WHERE organization_id = $1 ORDER BY leave_code ASC`,
    [organizationId]
  );
  return rows.map(mapLeaveType);
}

async function findLeaveTypeById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT * FROM hr_leave_types WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  return mapLeaveType(rows[0]);
}

async function insertLeaveType(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_leave_types (
       organization_id, leave_code, name, is_paid, accrual_days_per_year,
       max_carryover_days, requires_approval, allow_negative_balance, is_active, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      data.organizationId,
      data.leaveCode,
      data.name,
      data.isPaid !== false,
      data.accrualDaysPerYear || '0.0000',
      data.maxCarryoverDays || '0.0000',
      data.requiresApproval !== false,
      Boolean(data.allowNegativeBalance),
      data.isActive !== false,
      data.actorUserId || null
    ]
  );
  return mapLeaveType(rows[0]);
}

async function listLeaveBalances(
  client,
  organizationId,
  { employeeId = null, leaveYear = null } = {}
) {
  const params = [organizationId];
  const where = ['lb.organization_id = $1'];
  if (employeeId) {
    params.push(employeeId);
    where.push(`lb.employee_id = $${params.length}`);
  }
  if (leaveYear) {
    params.push(Number(leaveYear));
    where.push(`lb.leave_year = $${params.length}`);
  }
  const { rows } = await client.query(
    `SELECT lb.*, e.employee_code, e.full_name AS employee_name, lt.leave_code, lt.name AS leave_type_name
     FROM hr_leave_balances lb
     JOIN employees e ON e.organization_id = lb.organization_id AND e.id = lb.employee_id
     JOIN hr_leave_types lt ON lt.organization_id = lb.organization_id AND lt.id = lb.leave_type_id
     WHERE ${where.join(' AND ')}
     ORDER BY lb.leave_year DESC, e.employee_code ASC`,
    params
  );
  return rows.map(mapLeaveBalance);
}

async function findLeaveBalance(client, organizationId, employeeId, leaveTypeId, leaveYear) {
  const { rows } = await client.query(
    `SELECT lb.*, e.employee_code, e.full_name AS employee_name, lt.leave_code, lt.name AS leave_type_name
     FROM hr_leave_balances lb
     JOIN employees e ON e.organization_id = lb.organization_id AND e.id = lb.employee_id
     JOIN hr_leave_types lt ON lt.organization_id = lb.organization_id AND lt.id = lb.leave_type_id
     WHERE lb.organization_id = $1
       AND lb.employee_id = $2
       AND lb.leave_type_id = $3
       AND lb.leave_year = $4`,
    [organizationId, employeeId, leaveTypeId, Number(leaveYear)]
  );
  return mapLeaveBalance(rows[0]);
}

async function upsertLeaveBalanceAllocation(client, data) {
  await client.query(
    `INSERT INTO hr_leave_balances (
       organization_id, employee_id, leave_type_id, leave_year,
       allocated_days, carried_over_days
     ) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (employee_id, leave_type_id, leave_year)
     DO UPDATE SET allocated_days = EXCLUDED.allocated_days,
                   carried_over_days = EXCLUDED.carried_over_days`,
    [
      data.organizationId,
      data.employeeId,
      data.leaveTypeId,
      Number(data.leaveYear),
      data.allocatedDays,
      data.carriedOverDays || '0.0000'
    ]
  );
  return findLeaveBalance(
    client,
    data.organizationId,
    data.employeeId,
    data.leaveTypeId,
    data.leaveYear
  );
}

async function adjustLeaveBalancePending(
  client,
  organizationId,
  employeeId,
  leaveTypeId,
  leaveYear,
  deltaDays
) {
  await client.query(
    `INSERT INTO hr_leave_balances (
       organization_id, employee_id, leave_type_id, leave_year, pending_days
     ) VALUES ($1, $2, $3, $4, GREATEST(0, $5::numeric))
     ON CONFLICT (employee_id, leave_type_id, leave_year)
     DO UPDATE SET pending_days = GREATEST(0, hr_leave_balances.pending_days + $5::numeric)`,
    [organizationId, employeeId, leaveTypeId, Number(leaveYear), deltaDays]
  );
}

async function commitLeaveBalanceApproval(
  client,
  organizationId,
  employeeId,
  leaveTypeId,
  leaveYear,
  totalDays
) {
  await client.query(
    `UPDATE hr_leave_balances
     SET pending_days = GREATEST(0, pending_days - $5::numeric),
         used_days = used_days + $5::numeric
     WHERE organization_id = $1 AND employee_id = $2 AND leave_type_id = $3 AND leave_year = $4`,
    [organizationId, employeeId, leaveTypeId, Number(leaveYear), totalDays]
  );
}

async function releaseUsedOrPendingBalance(
  client,
  organizationId,
  employeeId,
  leaveTypeId,
  leaveYear,
  wasApproved,
  totalDays
) {
  const col = wasApproved ? 'used_days' : 'pending_days';
  await client.query(
    `UPDATE hr_leave_balances
     SET ${col} = GREATEST(0, ${col} - $5::numeric)
     WHERE organization_id = $1 AND employee_id = $2 AND leave_type_id = $3 AND leave_year = $4`,
    [organizationId, employeeId, leaveTypeId, Number(leaveYear), totalDays]
  );
}

async function listLeaveRequests(
  client,
  organizationId,
  { employeeId = null, status = null, periodStart = null, periodEnd = null } = {}
) {
  const params = [organizationId];
  const where = ['lr.organization_id = $1'];
  if (employeeId) {
    params.push(employeeId);
    where.push(`lr.employee_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`lr.status = $${params.length}`);
  }
  if (periodStart && periodEnd) {
    params.push(periodStart, periodEnd);
    where.push(
      `lr.start_date <= $${params.length}::date AND lr.end_date >= $${params.length - 1}::date`
    );
  }
  const { rows } = await client.query(
    `SELECT lr.*, e.employee_code, e.full_name AS employee_name, lt.leave_code, lt.is_paid
     FROM hr_leave_requests lr
     JOIN employees e ON e.organization_id = lr.organization_id AND e.id = lr.employee_id
     JOIN hr_leave_types lt ON lt.organization_id = lr.organization_id AND lt.id = lr.leave_type_id
     WHERE ${where.join(' AND ')}
     ORDER BY lr.start_date DESC, lr.created_at DESC`,
    params
  );
  return rows.map(mapLeaveRequest);
}

async function findLeaveRequestById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT lr.*, e.employee_code, e.full_name AS employee_name, lt.leave_code, lt.is_paid
     FROM hr_leave_requests lr
     JOIN employees e ON e.organization_id = lr.organization_id AND e.id = lr.employee_id
     JOIN hr_leave_types lt ON lt.organization_id = lr.organization_id AND lt.id = lr.leave_type_id
     WHERE lr.organization_id = $1 AND lr.id = $2`,
    [organizationId, id]
  );
  return mapLeaveRequest(rows[0]);
}

async function insertLeaveRequest(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_leave_requests (
       organization_id, employee_id, leave_type_id, request_number,
       start_date, end_date, total_days, is_half_day, reason,
       document_id, status, idempotency_key, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      data.organizationId,
      data.employeeId,
      data.leaveTypeId,
      data.requestNumber,
      data.startDate,
      data.endDate,
      data.totalDays,
      Boolean(data.isHalfDay),
      data.reason,
      data.documentId || null,
      data.status || 'SUBMITTED',
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return findLeaveRequestById(client, data.organizationId, rows[0].id);
}

async function updateLeaveRequestStatus(
  client,
  organizationId,
  id,
  { status, actorUserId, reason = null }
) {
  await client.query(
    `UPDATE hr_leave_requests
     SET status = $3::varchar,
         approved_by = CASE WHEN $3::varchar IN ('APPROVED', 'REJECTED') THEN $4::uuid ELSE approved_by END,
         approved_at = CASE WHEN $3::varchar IN ('APPROVED', 'REJECTED') THEN NOW() ELSE approved_at END,
         rejection_reason = CASE WHEN $3::varchar = 'REJECTED' THEN $5::text ELSE rejection_reason END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, id, status, actorUserId || null, reason]
  );
  return findLeaveRequestById(client, organizationId, id);
}

async function listPayrollSnapshots(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_timesheet_payroll_snapshots
     WHERE organization_id = $1
     ORDER BY period_end DESC, locked_at DESC`,
    [organizationId]
  );
  const res = [];
  for (const r of rows) {
    const { rows: lineRows } = await client.query(
      `SELECT l.*, e.employee_code, e.full_name AS employee_name
       FROM hr_timesheet_snapshot_lines l
       JOIN employees e ON e.organization_id = l.organization_id AND e.id = l.employee_id
       WHERE l.organization_id = $1 AND l.snapshot_id = $2
       ORDER BY e.employee_code ASC`,
      [organizationId, r.id]
    );
    res.push(
      mapSnapshot(
        r,
        lineRows.map((lr) => ({
          id: lr.id,
          employeeId: lr.employee_id,
          employeeCode: lr.employee_code,
          employeeName: lr.employee_name,
          workedDays: Number(lr.worked_days),
          lateDays: Number(lr.late_days),
          regularHours: String(lr.regular_hours),
          overtimeHours: String(lr.overtime_hours),
          paidLeaveDays: String(lr.paid_leave_days),
          unpaidLeaveDays: String(lr.unpaid_leave_days),
          holidayDays: Number(lr.holiday_days)
        }))
      )
    );
  }
  return res;
}

async function insertPayrollSnapshot(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_timesheet_payroll_snapshots (
       organization_id, snapshot_number, period_start, period_end, status,
       total_employees, total_regular_hours, total_overtime_hours,
       total_paid_leave_days, total_unpaid_leave_days, notes, locked_by
     ) VALUES ($1, $2, $3, $4, 'LOCKED', $5, $6, $7, $8, $9, $10, $11)
     RETURNING *`,
    [
      data.organizationId,
      data.snapshotNumber,
      data.periodStart,
      data.periodEnd,
      data.totalEmployees,
      data.totalRegularHours,
      data.totalOvertimeHours,
      data.totalPaidLeaveDays,
      data.totalUnpaidLeaveDays,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  const snap = rows[0];
  for (const ln of data.lines || []) {
    await client.query(
      `INSERT INTO hr_timesheet_snapshot_lines (
         organization_id, snapshot_id, employee_id, worked_days, late_days,
         regular_hours, overtime_hours, paid_leave_days, unpaid_leave_days, holiday_days
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        data.organizationId,
        snap.id,
        ln.employeeId,
        ln.workedDays,
        ln.lateDays,
        ln.regularHours,
        ln.overtimeHours,
        ln.paidLeaveDays,
        ln.unpaidLeaveDays,
        ln.holidayDays
      ]
    );
  }

  const all = await listPayrollSnapshots(client, data.organizationId);
  return all.find((s) => s.id === snap.id);
}

module.exports = {
  listLeaveTypes,
  findLeaveTypeById,
  insertLeaveType,
  listLeaveBalances,
  findLeaveBalance,
  upsertLeaveBalanceAllocation,
  adjustLeaveBalancePending,
  commitLeaveBalanceApproval,
  releaseUsedOrPendingBalance,
  listLeaveRequests,
  findLeaveRequestById,
  insertLeaveRequest,
  updateLeaveRequestStatus,
  listPayrollSnapshots,
  insertPayrollSnapshot
};
