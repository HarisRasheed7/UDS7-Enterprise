'use strict';

const Decimal = require('decimal.js');
const { BusinessRuleError, ForbiddenError, ValidationError } = require('../../../utils/errors');

function roundMinutesToInterval(minutes, intervalMinutes = 15) {
  const interval = Number(intervalMinutes || 1);
  if (!Number.isInteger(interval) || interval <= 0) {
    throw new ValidationError(`Invalid rounding interval: ${intervalMinutes}`);
  }
  const mins = Math.max(0, Math.round(Number(minutes || 0)));
  if (interval === 1) return mins;
  return Math.round(mins / interval) * interval;
}

/**
 * Computes overnight-safe worked, regular, overtime, and late minutes for an
 * attendance capture using configured shift rules, timezone-aware timestamps, and rounding.
 */
function evaluateAttendanceCapture({
  attendanceDate,
  checkInAt,
  checkOutAt,
  shift = null,
  explicitStatus = null
}) {
  if (!checkInAt || !checkOutAt) {
    return {
      attendanceStatus: explicitStatus || 'PRESENT',
      regularMinutes: 0,
      overtimeMinutes: 0,
      lateMinutes: 0
    };
  }

  const inMs = new Date(checkInAt).getTime();
  const outMs = new Date(checkOutAt).getTime();
  if (!Number.isFinite(inMs) || !Number.isFinite(outMs)) {
    throw new ValidationError('Invalid checkInAt or checkOutAt timestamp.');
  }
  if (outMs < inMs) {
    throw new ValidationError(
      'checkOutAt cannot be earlier than checkInAt; include calendar date on overnight shifts.'
    );
  }

  const rawElapsedMinutes = Math.floor((outMs - inMs) / 60000);
  const breakMins = shift ? Number(shift.breakMinutes ?? 0) : 0;
  // Only deduct full break if worked duration meaningfully exceeds break duration.
  const netMinutes =
    rawElapsedMinutes > breakMins ? rawElapsedMinutes - breakMins : rawElapsedMinutes;
  const interval = shift ? Number(shift.roundingIntervalMinutes || 15) : 15;
  const roundedWorked = roundMinutesToInterval(netMinutes, interval);

  const overtimeThreshold = shift ? Number(shift.overtimeThresholdMinutes || 480) : 480;
  const regularMinutes = Math.min(roundedWorked, overtimeThreshold);
  const overtimeMinutes = Math.max(0, roundedWorked - overtimeThreshold);

  let lateMinutes = 0;
  if (shift && shift.startTime && attendanceDate) {
    // Parse shift startTime on attendanceDate (using local clock or UTC offset matching checkInAt if provided).
    const startParts = String(shift.startTime).split(':');
    const hh = Number(startParts[0] || 0);
    const mm = Number(startParts[1] || 0);
    // Derive timezone offset suffix from checkInAt ISO string if present (e.g. +05:00 or Z)
    const offsetMatch = String(checkInAt).match(/(Z|[+-]\d{2}:\d{2})$/);
    const offsetSuffix = offsetMatch ? offsetMatch[1] : 'Z';
    const shiftStartIso = `${attendanceDate}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00${offsetSuffix}`;
    const shiftStartMs = new Date(shiftStartIso).getTime();
    if (Number.isFinite(shiftStartMs)) {
      const delayMins = Math.floor((inMs - shiftStartMs) / 60000);
      const grace = Number(shift.graceLateMinutes ?? 0);
      if (delayMins > grace) {
        lateMinutes = delayMins;
      }
    }
  }

  const derivedStatus = explicitStatus || (lateMinutes > 0 ? 'LATE' : 'PRESENT');

  return {
    attendanceStatus: derivedStatus,
    regularMinutes,
    overtimeMinutes,
    lateMinutes
  };
}

function assertAttendanceDecidable(record, actorUserId) {
  if (!record) throw new BusinessRuleError('Attendance record not found.');
  if (record.status === 'LOCKED') {
    throw new BusinessRuleError(
      `Attendance record ${record.recordNumber} is LOCKED in a payroll snapshot.`
    );
  }
  if (!['DRAFT', 'SUBMITTED'].includes(record.status)) {
    throw new BusinessRuleError(
      `Attendance record ${record.recordNumber} cannot be decided from status ${record.status}.`
    );
  }
  if (actorUserId && record.createdBy === actorUserId) {
    throw new ForbiddenError(
      `Segregation of Duties (SOD_HR_ATTENDANCE_APPROVAL): submitter cannot self-approve ${record.recordNumber}.`
    );
  }
}

function assertAttendanceEditable(record) {
  if (!record) throw new BusinessRuleError('Attendance record not found.');
  if (record.status === 'LOCKED') {
    throw new BusinessRuleError(
      `Late edit blocked: attendance record ${record.recordNumber} is LOCKED by a payroll snapshot.`
    );
  }
}

function toFixed4(val) {
  return new Decimal(val || 0).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

/**
 * Aggregates approved attendance and approved leave requests per employee for a payroll snapshot.
 */
function buildPayrollTimesheetLines({ attendanceLogs = [], leaveRequests = [], employees = [] }) {
  const map = new Map();

  function ensureEmp(empId) {
    if (!map.has(empId)) {
      map.set(empId, {
        employeeId: empId,
        workedDays: 0,
        lateDays: 0,
        regularMinutes: 0,
        overtimeMinutes: 0,
        paidLeaveDays: new Decimal(0),
        unpaidLeaveDays: new Decimal(0),
        holidayDays: 0
      });
    }
    return map.get(empId);
  }

  for (const log of attendanceLogs) {
    if (!['APPROVED', 'LOCKED'].includes(log.status)) continue;
    const row = ensureEmp(log.employeeId);
    if (log.attendanceStatus === 'HOLIDAY') {
      row.holidayDays += 1;
    } else if (['PRESENT', 'LATE', 'HALF_DAY'].includes(log.attendanceStatus)) {
      row.workedDays += 1;
      if (log.attendanceStatus === 'LATE' || Number(log.lateMinutes || 0) > 0) {
        row.lateDays += 1;
      }
    }
    row.regularMinutes += Number(log.regularMinutes || 0);
    row.overtimeMinutes += Number(log.overtimeMinutes || 0);
  }

  for (const lr of leaveRequests) {
    if (lr.status !== 'APPROVED') continue;
    const row = ensureEmp(lr.employeeId);
    const days = new Decimal(lr.totalDays || 0);
    if (lr.isPaid !== false) {
      row.paidLeaveDays = row.paidLeaveDays.plus(days);
    } else {
      row.unpaidLeaveDays = row.unpaidLeaveDays.plus(days);
    }
  }

  for (const emp of employees) {
    if (!emp.isArchived && emp.employmentStatus === 'ACTIVE' && !map.has(emp.id)) {
      // Include active employees only if they had time or leave records unless explicitly needed
    }
  }

  const lines = [];
  let totalRegularHours = new Decimal(0);
  let totalOvertimeHours = new Decimal(0);
  let totalPaidLeaveDays = new Decimal(0);
  let totalUnpaidLeaveDays = new Decimal(0);

  for (const item of map.values()) {
    const regHours = new Decimal(item.regularMinutes).div(60);
    const otHours = new Decimal(item.overtimeMinutes).div(60);
    totalRegularHours = totalRegularHours.plus(regHours);
    totalOvertimeHours = totalOvertimeHours.plus(otHours);
    totalPaidLeaveDays = totalPaidLeaveDays.plus(item.paidLeaveDays);
    totalUnpaidLeaveDays = totalUnpaidLeaveDays.plus(item.unpaidLeaveDays);

    lines.push({
      employeeId: item.employeeId,
      workedDays: item.workedDays,
      lateDays: item.lateDays,
      regularHours: toFixed4(regHours),
      overtimeHours: toFixed4(otHours),
      paidLeaveDays: toFixed4(item.paidLeaveDays),
      unpaidLeaveDays: toFixed4(item.unpaidLeaveDays),
      holidayDays: item.holidayDays
    });
  }

  return {
    totalEmployees: lines.length,
    totalRegularHours: toFixed4(totalRegularHours),
    totalOvertimeHours: toFixed4(totalOvertimeHours),
    totalPaidLeaveDays: toFixed4(totalPaidLeaveDays),
    totalUnpaidLeaveDays: toFixed4(totalUnpaidLeaveDays),
    lines
  };
}

module.exports = {
  roundMinutesToInterval,
  evaluateAttendanceCapture,
  assertAttendanceDecidable,
  assertAttendanceEditable,
  buildPayrollTimesheetLines,
  toFixed4
};
