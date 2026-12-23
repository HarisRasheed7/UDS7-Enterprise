'use strict';

const { toDateOnly } = require('./timeCommon.repository');

function mapShift(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    shiftCode: r.shift_code,
    name: r.name,
    timezone: r.timezone,
    startTime: String(r.start_time),
    endTime: String(r.end_time),
    isOvernight: Boolean(r.is_overnight),
    breakMinutes: Number(r.break_minutes),
    graceLateMinutes: Number(r.grace_late_minutes),
    roundingIntervalMinutes: Number(r.rounding_interval_minutes),
    overtimeThresholdMinutes: Number(r.overtime_threshold_minutes),
    status: r.status,
    version: Number(r.version),
    createdAt: r.created_at
  };
}

function mapSchedule(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeName: r.employee_name || null,
    employeeCode: r.employee_code || null,
    shiftId: r.shift_id,
    shiftCode: r.shift_code || null,
    shiftName: r.shift_name || null,
    branchId: r.branch_id,
    effectiveFrom: toDateOnly(r.effective_from),
    effectiveTo: toDateOnly(r.effective_to),
    workDays: r.work_days,
    isActive: Boolean(r.is_active),
    createdAt: r.created_at
  };
}

function mapHoliday(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    branchId: r.branch_id,
    holidayDate: toDateOnly(r.holiday_date),
    name: r.name,
    holidayType: r.holiday_type,
    isPaid: Boolean(r.is_paid),
    createdAt: r.created_at
  };
}

function mapAttendance(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeName: r.employee_name || null,
    employeeCode: r.employee_code || null,
    shiftId: r.shift_id,
    shiftCode: r.shift_code || null,
    recordNumber: r.record_number,
    attendanceDate: toDateOnly(r.attendance_date),
    checkInAt: r.check_in_at,
    checkOutAt: r.check_out_at,
    attendanceStatus: r.attendance_status,
    regularMinutes: Number(r.regular_minutes),
    overtimeMinutes: Number(r.overtime_minutes),
    lateMinutes: Number(r.late_minutes),
    sourceType: r.source_type,
    deviceReference: r.device_reference,
    externalEventId: r.external_event_id,
    correctionReason: r.correction_reason,
    status: r.status,
    lockedSnapshotId: r.locked_snapshot_id,
    createdBy: r.created_by,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

async function listShifts(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_shifts WHERE organization_id = $1 ORDER BY shift_code ASC`,
    [organizationId]
  );
  return rows.map(mapShift);
}

async function findShiftById(client, organizationId, id) {
  if (!id) return null;
  const { rows } = await client.query(
    `SELECT * FROM hr_shifts WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  return mapShift(rows[0]);
}

async function insertShift(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_shifts (
       organization_id, shift_code, name, timezone, start_time, end_time,
       is_overnight, break_minutes, grace_late_minutes, rounding_interval_minutes,
       overtime_threshold_minutes, status, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)
     RETURNING *`,
    [
      data.organizationId,
      data.shiftCode,
      data.name,
      data.timezone || 'Asia/Karachi',
      data.startTime,
      data.endTime,
      Boolean(data.isOvernight),
      Number(data.breakMinutes ?? 60),
      Number(data.graceLateMinutes ?? 15),
      Number(data.roundingIntervalMinutes ?? 15),
      Number(data.overtimeThresholdMinutes ?? 480),
      data.status || 'ACTIVE',
      data.actorUserId || null
    ]
  );
  return mapShift(rows[0]);
}

async function listShiftSchedules(client, organizationId, { employeeId = null } = {}) {
  const params = [organizationId];
  let filter = '';
  if (employeeId) {
    params.push(employeeId);
    filter = ' AND ss.employee_id = $2';
  }
  const { rows } = await client.query(
    `SELECT ss.*, e.employee_code, e.full_name AS employee_name, s.shift_code, s.name AS shift_name
     FROM hr_shift_schedules ss
     JOIN employees e ON e.organization_id = ss.organization_id AND e.id = ss.employee_id
     JOIN hr_shifts s ON s.organization_id = ss.organization_id AND s.id = ss.shift_id
     WHERE ss.organization_id = $1${filter}
     ORDER BY ss.effective_from DESC`,
    params
  );
  return rows.map(mapSchedule);
}

async function findActiveShiftForEmployeeDate(client, organizationId, employeeId, attendanceDate) {
  const { rows } = await client.query(
    `SELECT s.*
     FROM hr_shift_schedules ss
     JOIN hr_shifts s ON s.organization_id = ss.organization_id AND s.id = ss.shift_id
     WHERE ss.organization_id = $1
       AND ss.employee_id = $2
       AND ss.is_active = TRUE
       AND ss.effective_from <= $3::date
       AND (ss.effective_to IS NULL OR ss.effective_to >= $3::date)
     ORDER BY ss.effective_from DESC
     LIMIT 1`,
    [organizationId, employeeId, attendanceDate]
  );
  return mapShift(rows[0]);
}

async function insertShiftSchedule(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_shift_schedules (
       organization_id, employee_id, shift_id, branch_id,
       effective_from, effective_to, work_days, is_active, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      data.organizationId,
      data.employeeId,
      data.shiftId,
      data.branchId || null,
      data.effectiveFrom,
      data.effectiveTo || null,
      data.workDays || [1, 2, 3, 4, 5],
      data.isActive !== false,
      data.actorUserId || null
    ]
  );
  const { rows: full } = await client.query(
    `SELECT ss.*, e.employee_code, e.full_name AS employee_name, s.shift_code, s.name AS shift_name
     FROM hr_shift_schedules ss
     JOIN employees e ON e.organization_id = ss.organization_id AND e.id = ss.employee_id
     JOIN hr_shifts s ON s.organization_id = ss.organization_id AND s.id = ss.shift_id
     WHERE ss.organization_id = $1 AND ss.id = $2`,
    [data.organizationId, rows[0].id]
  );
  return mapSchedule(full[0]);
}

async function listHolidays(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_holidays WHERE organization_id = $1 ORDER BY holiday_date ASC`,
    [organizationId]
  );
  return rows.map(mapHoliday);
}

async function insertHoliday(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_holidays (
       organization_id, branch_id, holiday_date, name, holiday_type, is_paid, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      data.organizationId,
      data.branchId || null,
      data.holidayDate,
      data.name,
      data.holidayType || 'PUBLIC',
      data.isPaid !== false,
      data.actorUserId || null
    ]
  );
  return mapHoliday(rows[0]);
}

async function findAttendanceByExternalId(client, organizationId, employeeId, externalEventId) {
  if (!externalEventId) return null;
  const { rows } = await client.query(
    `SELECT id FROM hr_attendance_logs
     WHERE organization_id = $1 AND employee_id = $2 AND external_event_id = $3`,
    [organizationId, employeeId, externalEventId]
  );
  return rows[0] || null;
}

async function listAttendanceLogs(
  client,
  organizationId,
  { employeeId = null, fromDate = null, toDate = null, status = null } = {}
) {
  const params = [organizationId];
  const where = ['al.organization_id = $1'];
  if (employeeId) {
    params.push(employeeId);
    where.push(`al.employee_id = $${params.length}`);
  }
  if (fromDate) {
    params.push(fromDate);
    where.push(`al.attendance_date >= $${params.length}::date`);
  }
  if (toDate) {
    params.push(toDate);
    where.push(`al.attendance_date <= $${params.length}::date`);
  }
  if (status) {
    params.push(status);
    where.push(`al.status = $${params.length}`);
  }
  const { rows } = await client.query(
    `SELECT al.*, e.employee_code, e.full_name AS employee_name, s.shift_code
     FROM hr_attendance_logs al
     JOIN employees e ON e.organization_id = al.organization_id AND e.id = al.employee_id
     LEFT JOIN hr_shifts s ON s.organization_id = al.organization_id AND s.id = al.shift_id
     WHERE ${where.join(' AND ')}
     ORDER BY al.attendance_date DESC, al.created_at DESC`,
    params
  );
  return rows.map(mapAttendance);
}

async function findAttendanceById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT al.*, e.employee_code, e.full_name AS employee_name, s.shift_code
     FROM hr_attendance_logs al
     JOIN employees e ON e.organization_id = al.organization_id AND e.id = al.employee_id
     LEFT JOIN hr_shifts s ON s.organization_id = al.organization_id AND s.id = al.shift_id
     WHERE al.organization_id = $1 AND al.id = $2`,
    [organizationId, id]
  );
  return mapAttendance(rows[0]);
}

async function insertAttendanceLog(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_attendance_logs (
       organization_id, employee_id, shift_id, record_number, attendance_date,
       check_in_at, check_out_at, attendance_status, regular_minutes,
       overtime_minutes, late_minutes, source_type, device_reference,
       external_event_id, correction_reason, status, created_by
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9,
       $10, $11, $12, $13,
       $14, $15, $16, $17
     ) RETURNING id`,
    [
      data.organizationId,
      data.employeeId,
      data.shiftId || null,
      data.recordNumber,
      data.attendanceDate,
      data.checkInAt || null,
      data.checkOutAt || null,
      data.attendanceStatus,
      Number(data.regularMinutes || 0),
      Number(data.overtimeMinutes || 0),
      Number(data.lateMinutes || 0),
      data.sourceType || 'MANUAL',
      data.deviceReference || null,
      data.externalEventId || null,
      data.correctionReason || null,
      data.status || 'SUBMITTED',
      data.actorUserId || null
    ]
  );
  return findAttendanceById(client, data.organizationId, rows[0].id);
}

async function updateAttendanceCorrection(client, organizationId, id, data) {
  await client.query(
    `UPDATE hr_attendance_logs
     SET shift_id = COALESCE($3, shift_id),
         check_in_at = COALESCE($4, check_in_at),
         check_out_at = COALESCE($5, check_out_at),
         attendance_status = COALESCE($6, attendance_status),
         regular_minutes = COALESCE($7, regular_minutes),
         overtime_minutes = COALESCE($8, overtime_minutes),
         late_minutes = COALESCE($9, late_minutes),
         correction_reason = $10,
         source_type = 'CORRECTION',
         status = 'SUBMITTED',
         approved_by = NULL,
         approved_at = NULL,
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      id,
      data.shiftId ?? null,
      data.checkInAt ?? null,
      data.checkOutAt ?? null,
      data.attendanceStatus ?? null,
      data.regularMinutes ?? null,
      data.overtimeMinutes ?? null,
      data.lateMinutes ?? null,
      data.correctionReason
    ]
  );
  return findAttendanceById(client, organizationId, id);
}

async function markAttendanceDecision(client, organizationId, id, { approved, actorUserId }) {
  await client.query(
    `UPDATE hr_attendance_logs
     SET status = $3,
         approved_by = $4,
         approved_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, id, approved ? 'APPROVED' : 'REJECTED', actorUserId]
  );
  return findAttendanceById(client, organizationId, id);
}

async function lockApprovedAttendanceInRange(
  client,
  organizationId,
  { snapshotId, periodStart, periodEnd }
) {
  const { rows } = await client.query(
    `UPDATE hr_attendance_logs
     SET status = 'LOCKED',
         locked_snapshot_id = $2,
         version = version + 1
     WHERE organization_id = $1
       AND attendance_date >= $3::date
       AND attendance_date <= $4::date
       AND status = 'APPROVED'
     RETURNING id`,
    [organizationId, snapshotId, periodStart, periodEnd]
  );
  return rows.length;
}

module.exports = {
  listShifts,
  findShiftById,
  insertShift,
  listShiftSchedules,
  findActiveShiftForEmployeeDate,
  insertShiftSchedule,
  listHolidays,
  insertHoliday,
  findAttendanceByExternalId,
  listAttendanceLogs,
  findAttendanceById,
  insertAttendanceLog,
  updateAttendanceCorrection,
  markAttendanceDecision,
  lockApprovedAttendanceInRange
};
