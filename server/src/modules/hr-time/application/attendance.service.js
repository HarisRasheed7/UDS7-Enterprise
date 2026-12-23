'use strict';

const { PERMISSIONS, ERROR_CODES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { ConflictError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeTime,
  emitTimeAudit,
  runWithTimeIdempotency
} = require('./timeSupport');

async function listShifts({ pool, tenantContext, tenantCache = null }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listShifts(client, tenantContext.organizationId)
  );
}

async function createShift({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    try {
      const created = await repo.insertShift(client, {
        organizationId: tenantContext.organizationId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitTimeAudit(client, tenantContext, {
        action: 'HR_SHIFT_CREATED',
        entityType: 'hr_shift',
        auditEntityType: 'SHIFT',
        entityId: created.id,
        documentNumber: created.shiftCode,
        summary: `Created shift ${created.shiftCode} (${created.startTime}-${created.endTime}, overnight=${created.isOvernight})`,
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Shift code ${payload.shiftCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function listShiftSchedules({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listShiftSchedules(client, tenantContext.organizationId, filters)
  );
}

async function createShiftSchedule({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_MANAGE,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const emp = await repo.findEmployeeBasicById(client, orgId, payload.employeeId);
    if (!emp) throw new NotFoundError(`Employee ${payload.employeeId} not found.`);
    const shift = await repo.findShiftById(client, orgId, payload.shiftId);
    if (!shift) throw new NotFoundError(`Shift ${payload.shiftId} not found.`);
    if (payload.branchId) {
      const br = await repo.findBranchById(client, orgId, payload.branchId);
      if (!br) throw new NotFoundError(`Branch ${payload.branchId} not found.`);
    }

    const created = await repo.insertShiftSchedule(client, {
      organizationId: orgId,
      actorUserId: tenantContext.userId || null,
      ...payload
    });
    await emitTimeAudit(client, tenantContext, {
      action: 'HR_SHIFT_SCHEDULED',
      entityType: 'hr_shift_schedule',
      auditEntityType: 'SCHEDULE',
      entityId: created.id,
      documentNumber: emp.employeeCode,
      summary: `Assigned shift ${shift.shiftCode} to ${emp.employeeCode} from ${created.effectiveFrom}`,
      context
    });
    return created;
  });
}

async function listHolidays({ pool, tenantContext, tenantCache = null }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listHolidays(client, tenantContext.organizationId)
  );
}

async function createHoliday({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_MANAGE,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.branchId) {
      const br = await repo.findBranchById(client, orgId, payload.branchId);
      if (!br) throw new NotFoundError(`Branch ${payload.branchId} not found.`);
    }
    try {
      const created = await repo.insertHoliday(client, {
        organizationId: orgId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitTimeAudit(client, tenantContext, {
        action: 'HR_HOLIDAY_CREATED',
        entityType: 'hr_holiday',
        auditEntityType: 'HOLIDAY',
        entityId: created.id,
        documentNumber: created.holidayDate,
        summary: `Added holiday ${created.name} on ${created.holidayDate}`,
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Holiday "${payload.name}" already exists on ${payload.holidayDate}.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function resolveShiftForCaptureInTx(client, orgId, employeeId, shiftId, attendanceDate) {
  if (shiftId) {
    const s = await repo.findShiftById(client, orgId, shiftId);
    if (!s) throw new NotFoundError(`Shift ${shiftId} not found.`);
    return s;
  }
  return repo.findActiveShiftForEmployeeDate(client, orgId, employeeId, attendanceDate);
}

async function listAttendanceLogs({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAttendanceLogs(client, tenantContext.organizationId, filters)
  );
}

async function captureAttendance({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const emp = await repo.findEmployeeBasicById(client, orgId, payload.employeeId);
    if (!emp) throw new NotFoundError(`Employee ${payload.employeeId} not found.`);

    const shift = await resolveShiftForCaptureInTx(
      client,
      orgId,
      payload.employeeId,
      payload.shiftId,
      payload.attendanceDate
    );

    const evaluated = domain.evaluateAttendanceCapture({
      attendanceDate: payload.attendanceDate,
      checkInAt: payload.checkInAt,
      checkOutAt: payload.checkOutAt,
      shift,
      explicitStatus: payload.attendanceStatus || null
    });

    const recordNumber = await repo.allocateTimeSequence(client, orgId, 'ATTENDANCE', 'ATT');
    try {
      const created = await repo.insertAttendanceLog(client, {
        organizationId: orgId,
        employeeId: payload.employeeId,
        shiftId: shift ? shift.id : null,
        recordNumber,
        attendanceDate: payload.attendanceDate,
        checkInAt: payload.checkInAt || null,
        checkOutAt: payload.checkOutAt || null,
        ...evaluated,
        sourceType: payload.sourceType || 'MANUAL',
        deviceReference: payload.deviceReference || null,
        externalEventId: payload.externalEventId || null,
        correctionReason: payload.correctionReason || null,
        status: payload.submitForApproval === false ? 'DRAFT' : 'SUBMITTED',
        actorUserId: tenantContext.userId || null
      });
      await emitTimeAudit(client, tenantContext, {
        action: 'HR_ATTENDANCE_CAPTURED',
        entityType: 'hr_attendance_log',
        auditEntityType: 'ATTENDANCE',
        entityId: created.id,
        documentNumber: created.recordNumber,
        summary: `Captured attendance ${created.recordNumber} for ${emp.employeeCode} (${created.attendanceDate}, reg=${created.regularMinutes}m, ot=${created.overtimeMinutes}m)`,
        outboxEventType: 'hr.attendance.captured',
        outboxPayload: { attendanceId: created.id, employeeId: emp.id },
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Duplicate attendance externalEventId "${payload.externalEventId}" for employee.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function importAttendanceBatch({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executeImport = async () => {
      const inserted = [];
      let duplicatesSkipped = 0;

      for (const rec of payload.records || []) {
        const emp = await repo.findEmployeeBasicById(client, orgId, rec.employeeId);
        if (!emp) throw new NotFoundError(`Employee ${rec.employeeId} not found in import batch.`);

        if (rec.externalEventId) {
          const dup = await repo.findAttendanceByExternalId(
            client,
            orgId,
            rec.employeeId,
            rec.externalEventId
          );
          if (dup) {
            duplicatesSkipped += 1;
            continue;
          }
        }

        const shift = await resolveShiftForCaptureInTx(
          client,
          orgId,
          rec.employeeId,
          rec.shiftId,
          rec.attendanceDate
        );
        const evaluated = domain.evaluateAttendanceCapture({
          attendanceDate: rec.attendanceDate,
          checkInAt: rec.checkInAt,
          checkOutAt: rec.checkOutAt,
          shift,
          explicitStatus: rec.attendanceStatus || null
        });
        const recordNumber = await repo.allocateTimeSequence(client, orgId, 'ATTENDANCE', 'ATT');
        const created = await repo.insertAttendanceLog(client, {
          organizationId: orgId,
          employeeId: rec.employeeId,
          shiftId: shift ? shift.id : null,
          recordNumber,
          attendanceDate: rec.attendanceDate,
          checkInAt: rec.checkInAt || null,
          checkOutAt: rec.checkOutAt || null,
          ...evaluated,
          sourceType: rec.sourceType || 'IMPORT',
          deviceReference: rec.deviceReference || null,
          externalEventId: rec.externalEventId || null,
          correctionReason: rec.correctionReason || null,
          status: rec.submitForApproval === false ? 'DRAFT' : 'SUBMITTED',
          actorUserId: tenantContext.userId || null
        });
        inserted.push(created);
      }

      await emitTimeAudit(client, tenantContext, {
        action: 'HR_ATTENDANCE_BATCH_IMPORTED',
        entityType: 'hr_attendance_batch',
        auditEntityType: 'ATTENDANCE',
        entityId: orgId,
        summary: `Imported ${inserted.length} attendance records (${duplicatesSkipped} duplicate event(s) skipped)`,
        context
      });

      return {
        insertedCount: inserted.length,
        duplicatesSkipped,
        records: inserted
      };
    };

    if (payload.idempotencyKey) {
      const idem = await runWithTimeIdempotency(client, tenantContext, {
        operationScope: 'ATTENDANCE_IMPORT',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: payload,
        responseStatus: 201,
        execute: executeImport
      });
      return idem.data;
    }

    return executeImport();
  });
}

async function correctAttendance({
  pool,
  tenantContext,
  tenantCache = null,
  attendanceId,
  payload,
  context = {}
}) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findAttendanceById(client, orgId, attendanceId);
    if (!existing) throw new NotFoundError('Attendance record not found.');
    assertVersion(existing.version, payload.expectedVersion, 'attendance record');
    domain.assertAttendanceEditable(existing);

    const shift = await resolveShiftForCaptureInTx(
      client,
      orgId,
      existing.employeeId,
      payload.shiftId || existing.shiftId,
      existing.attendanceDate
    );

    const evaluated = domain.evaluateAttendanceCapture({
      attendanceDate: existing.attendanceDate,
      checkInAt: payload.checkInAt || existing.checkInAt,
      checkOutAt: payload.checkOutAt || existing.checkOutAt,
      shift,
      explicitStatus: payload.attendanceStatus || null
    });

    const updated = await repo.updateAttendanceCorrection(client, orgId, attendanceId, {
      shiftId: shift ? shift.id : existing.shiftId,
      checkInAt: payload.checkInAt || existing.checkInAt,
      checkOutAt: payload.checkOutAt || existing.checkOutAt,
      ...evaluated,
      correctionReason: payload.correctionReason
    });

    await emitTimeAudit(client, tenantContext, {
      action: 'HR_ATTENDANCE_CORRECTED',
      entityType: 'hr_attendance_log',
      auditEntityType: 'ATTENDANCE',
      entityId: updated.id,
      documentNumber: updated.recordNumber,
      summary: `Corrected attendance ${updated.recordNumber}: ${payload.correctionReason}`,
      context
    });
    return updated;
  });
}

async function decideAttendance({
  pool,
  tenantContext,
  tenantCache = null,
  attendanceId,
  payload,
  context = {}
}) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_APPROVE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findAttendanceById(client, orgId, attendanceId);
    if (!existing) throw new NotFoundError('Attendance record not found.');
    assertVersion(existing.version, payload.expectedVersion, 'attendance record');
    domain.assertAttendanceDecidable(existing, tenantContext.userId);

    const approved = payload.decision === 'APPROVE';
    const updated = await repo.markAttendanceDecision(client, orgId, attendanceId, {
      approved,
      actorUserId: tenantContext.userId || null
    });
    await emitTimeAudit(client, tenantContext, {
      action: approved ? 'HR_ATTENDANCE_APPROVED' : 'HR_ATTENDANCE_REJECTED',
      entityType: 'hr_attendance_log',
      auditEntityType: 'ATTENDANCE',
      entityId: updated.id,
      documentNumber: updated.recordNumber,
      summary: `${approved ? 'Approved' : 'Rejected'} attendance ${updated.recordNumber}`,
      context
    });
    return updated;
  });
}

module.exports = {
  listShifts,
  createShift,
  listShiftSchedules,
  createShiftSchedule,
  listHolidays,
  createHoliday,
  listAttendanceLogs,
  captureAttendance,
  importAttendanceBatch,
  correctAttendance,
  decideAttendance
};
