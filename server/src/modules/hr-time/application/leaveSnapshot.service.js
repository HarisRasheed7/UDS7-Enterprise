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

async function listLeaveTypes({ pool, tenantContext, tenantCache = null }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listLeaveTypes(client, tenantContext.organizationId)
  );
}

async function createLeaveType({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_LEAVE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    try {
      const created = await repo.insertLeaveType(client, {
        organizationId: tenantContext.organizationId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitTimeAudit(client, tenantContext, {
        action: 'HR_LEAVE_TYPE_CREATED',
        entityType: 'hr_leave_type',
        auditEntityType: 'LEAVE_TYPE',
        entityId: created.id,
        documentNumber: created.leaveCode,
        summary: `Created leave type ${created.leaveCode} (${created.name}, paid=${created.isPaid})`,
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Leave code ${payload.leaveCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function listLeaveBalances({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listLeaveBalances(client, tenantContext.organizationId, filters)
  );
}

async function allocateLeaveBalance({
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
    permissionCode: PERMISSIONS.HR_LEAVE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const emp = await repo.findEmployeeBasicById(client, orgId, payload.employeeId);
    if (!emp) throw new NotFoundError(`Employee ${payload.employeeId} not found.`);
    const lt = await repo.findLeaveTypeById(client, orgId, payload.leaveTypeId);
    if (!lt) throw new NotFoundError(`Leave type ${payload.leaveTypeId} not found.`);

    const saved = await repo.upsertLeaveBalanceAllocation(client, {
      organizationId: orgId,
      ...payload
    });
    await emitTimeAudit(client, tenantContext, {
      action: 'HR_LEAVE_BALANCE_ALLOCATED',
      entityType: 'hr_leave_balance',
      auditEntityType: 'LEAVE_BALANCE',
      entityId: saved.id,
      documentNumber: emp.employeeCode,
      summary: `Allocated ${saved.allocatedDays} ${lt.leaveCode} day(s) for ${emp.employeeCode} (${saved.leaveYear})`,
      context
    });
    return saved;
  });
}

async function listLeaveRequests({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listLeaveRequests(client, tenantContext.organizationId, filters)
  );
}

async function createLeaveRequest({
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
    permissionCode: PERMISSIONS.HR_LEAVE_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executeCreate = async () => {
      const emp = await repo.findEmployeeBasicById(client, orgId, payload.employeeId);
      if (!emp) throw new NotFoundError(`Employee ${payload.employeeId} not found.`);
      const lt = await repo.findLeaveTypeById(client, orgId, payload.leaveTypeId);
      if (!lt) throw new NotFoundError(`Leave type ${payload.leaveTypeId} not found.`);
      if (payload.documentId) {
        const doc = await repo.findDocumentById(client, orgId, payload.documentId);
        if (!doc) throw new NotFoundError(`Document ${payload.documentId} not found.`);
      }

      const existing = await repo.listLeaveRequests(client, orgId, {
        employeeId: payload.employeeId
      });
      domain.assertNoOverlappingLeave(payload.startDate, payload.endDate, existing);

      const totalDays =
        payload.totalDays ||
        domain.computeInclusiveDayCount(payload.startDate, payload.endDate, payload.isHalfDay);

      const leaveYear = Number(payload.startDate.slice(0, 4));
      const balance = await repo.findLeaveBalance(
        client,
        orgId,
        payload.employeeId,
        payload.leaveTypeId,
        leaveYear
      );
      domain.assertLeaveBalanceAvailable(lt, balance, totalDays);

      const requestNumber = await repo.allocateTimeSequence(client, orgId, 'LEAVE_REQUEST', 'LRQ');
      const status = payload.submitImmediately === false ? 'DRAFT' : 'SUBMITTED';

      const created = await repo.insertLeaveRequest(client, {
        organizationId: orgId,
        employeeId: payload.employeeId,
        leaveTypeId: payload.leaveTypeId,
        requestNumber,
        startDate: payload.startDate,
        endDate: payload.endDate,
        totalDays,
        isHalfDay: payload.isHalfDay,
        reason: payload.reason,
        documentId: payload.documentId || null,
        status,
        idempotencyKey: payload.idempotencyKey || null,
        actorUserId: tenantContext.userId || null
      });

      if (status === 'SUBMITTED') {
        await repo.adjustLeaveBalancePending(
          client,
          orgId,
          payload.employeeId,
          payload.leaveTypeId,
          leaveYear,
          totalDays
        );
      }

      await emitTimeAudit(client, tenantContext, {
        action: 'HR_LEAVE_REQUEST_CREATED',
        entityType: 'hr_leave_request',
        auditEntityType: 'LEAVE_REQUEST',
        entityId: created.id,
        documentNumber: created.requestNumber,
        summary: `Submitted leave request ${created.requestNumber} (${totalDays} day(s) ${lt.leaveCode})`,
        outboxEventType: 'hr.leave.submitted',
        outboxPayload: { leaveRequestId: created.id, employeeId: emp.id },
        context
      });
      return created;
    };

    if (payload.idempotencyKey) {
      const idem = await runWithTimeIdempotency(client, tenantContext, {
        operationScope: 'LEAVE_REQUEST_CREATE',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: payload,
        responseStatus: 201,
        execute: executeCreate
      });
      return idem.data;
    }

    return executeCreate();
  });
}

async function decideLeaveRequest({
  pool,
  tenantContext,
  tenantCache = null,
  requestId,
  payload,
  context = {}
}) {
  const permissionCode =
    payload.decision === 'CANCEL' ? PERMISSIONS.HR_LEAVE_MANAGE : PERMISSIONS.HR_LEAVE_APPROVE;

  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findLeaveRequestById(client, orgId, requestId);
    if (!existing) throw new NotFoundError('Leave request not found.');
    assertVersion(existing.version, payload.expectedVersion, 'leave request');
    domain.assertLeaveDecisionAllowed(existing, payload.decision, tenantContext.userId);

    const leaveYear = Number(existing.startDate.slice(0, 4));
    let nextStatus = 'APPROVED';
    if (payload.decision === 'REJECT') nextStatus = 'REJECTED';
    if (payload.decision === 'CANCEL') nextStatus = 'CANCELLED';

    const updated = await repo.updateLeaveRequestStatus(client, orgId, requestId, {
      status: nextStatus,
      actorUserId: tenantContext.userId || null,
      reason: payload.reason || null
    });

    if (nextStatus === 'APPROVED') {
      await repo.commitLeaveBalanceApproval(
        client,
        orgId,
        existing.employeeId,
        existing.leaveTypeId,
        leaveYear,
        existing.totalDays
      );
    } else if (nextStatus === 'REJECTED') {
      await repo.adjustLeaveBalancePending(
        client,
        orgId,
        existing.employeeId,
        existing.leaveTypeId,
        leaveYear,
        `-${existing.totalDays}`
      );
    } else if (nextStatus === 'CANCELLED') {
      if (existing.status === 'APPROVED' || existing.status === 'SUBMITTED') {
        await repo.releaseUsedOrPendingBalance(
          client,
          orgId,
          existing.employeeId,
          existing.leaveTypeId,
          leaveYear,
          existing.status === 'APPROVED',
          existing.totalDays
        );
      }
    }

    await emitTimeAudit(client, tenantContext, {
      action: `HR_LEAVE_REQUEST_${nextStatus}`,
      entityType: 'hr_leave_request',
      auditEntityType: 'LEAVE_REQUEST',
      entityId: updated.id,
      documentNumber: updated.requestNumber,
      summary: `Leave request ${updated.requestNumber} transitioned to ${nextStatus}`,
      outboxEventType: `hr.leave.${nextStatus.toLowerCase()}`,
      outboxPayload: { leaveRequestId: updated.id, status: nextStatus },
      context
    });

    return updated;
  });
}

async function listPayrollSnapshots({ pool, tenantContext, tenantCache = null }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPayrollSnapshots(client, tenantContext.organizationId)
  );
}

async function createAndLockPayrollSnapshot({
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
    permissionCode: PERMISSIONS.HR_PAYROLL_SNAPSHOT_LOCK
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const attendanceLogs = await repo.listAttendanceLogs(client, orgId, {
      fromDate: payload.periodStart,
      toDate: payload.periodEnd
    });
    const leaveRequests = await repo.listLeaveRequests(client, orgId, {
      status: 'APPROVED',
      periodStart: payload.periodStart,
      periodEnd: payload.periodEnd
    });

    const summary = domain.buildPayrollTimesheetLines({
      attendanceLogs,
      leaveRequests
    });

    const snapshotNumber = await repo.allocateTimeSequence(
      client,
      orgId,
      'PAYROLL_SNAPSHOT',
      'TPS'
    );
    const created = await repo.insertPayrollSnapshot(client, {
      organizationId: orgId,
      snapshotNumber,
      periodStart: payload.periodStart,
      periodEnd: payload.periodEnd,
      notes: payload.notes || null,
      actorUserId: tenantContext.userId || null,
      ...summary
    });

    const lockedCount = await repo.lockApprovedAttendanceInRange(client, orgId, {
      snapshotId: created.id,
      periodStart: payload.periodStart,
      periodEnd: payload.periodEnd
    });

    await emitTimeAudit(client, tenantContext, {
      action: 'HR_PAYROLL_SNAPSHOT_LOCKED',
      entityType: 'hr_timesheet_payroll_snapshot',
      auditEntityType: 'PAYROLL_SNAPSHOT',
      entityId: created.id,
      documentNumber: created.snapshotNumber,
      summary: `Locked timesheet snapshot ${created.snapshotNumber} (${payload.periodStart}..${payload.periodEnd}, lockedLogs=${lockedCount})`,
      outboxEventType: 'hr.timesheet.snapshot.locked',
      outboxPayload: {
        snapshotId: created.id,
        snapshotNumber: created.snapshotNumber,
        lockedAttendanceCount: lockedCount
      },
      context
    });

    return {
      ...created,
      lockedAttendanceCount: lockedCount
    };
  });
}

function escapeCsvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

async function exportAttendanceReportCsv({
  pool,
  tenantContext,
  tenantCache = null,
  filters = {},
  context = {}
}) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_EXPORT
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const logs = await repo.listAttendanceLogs(client, orgId, filters);

    const header = [
      'RecordNumber',
      'EmployeeCode',
      'EmployeeName',
      'AttendanceDate',
      'AttendanceStatus',
      'RegularMinutes',
      'OvertimeMinutes',
      'LateMinutes',
      'WorkflowStatus'
    ].join(',');

    const rows = logs.map((r) =>
      [
        r.recordNumber,
        r.employeeCode || '',
        r.employeeName || '',
        r.attendanceDate,
        r.attendanceStatus,
        r.regularMinutes,
        r.overtimeMinutes,
        r.lateMinutes,
        r.status
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    const csv = [header, ...rows].join('\n');

    await emitTimeAudit(client, tenantContext, {
      action: 'HR_ATTENDANCE_REPORT_EXPORTED',
      entityType: 'hr_attendance_report',
      auditEntityType: 'REPORT',
      entityId: orgId,
      summary: `Exported attendance report CSV (${logs.length} records)`,
      context
    });

    return {
      filename: 'hr-attendance-report.csv',
      mimeType: 'text/csv',
      rowCount: logs.length,
      csv
    };
  });
}

async function listTimeAuditEvents({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeTime({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_ATTENDANCE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listTimeAuditEvents(client, tenantContext.organizationId, query)
  );
}

module.exports = {
  listLeaveTypes,
  createLeaveType,
  listLeaveBalances,
  allocateLeaveBalance,
  listLeaveRequests,
  createLeaveRequest,
  decideLeaveRequest,
  listPayrollSnapshots,
  createAndLockPayrollSnapshot,
  exportAttendanceReportCsv,
  listTimeAuditEvents
};
