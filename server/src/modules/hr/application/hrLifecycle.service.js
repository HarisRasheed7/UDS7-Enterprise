'use strict';

const { PERMISSIONS, ERROR_CODES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { ConflictError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeHr,
  emitHrAudit,
  resolveEmployeeViewCapabilities,
  runWithHrIdempotency
} = require('./hrSupport');

async function listEmployeeContracts({
  pool,
  tenantContext,
  tenantCache = null,
  employeeId = null
}) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_COMPENSATION_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listEmployeeContracts(client, tenantContext.organizationId, employeeId)
  );
}

async function createEmployeeContract({
  pool,
  tenantContext,
  tenantCache = null,
  employeeId,
  payload,
  context = {}
}) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const emp = await repo.findEmployeeById(client, orgId, employeeId);
    if (!emp) throw new NotFoundError('Employee record not found.');

    const contractNumber =
      payload.contractNumber || (await repo.allocateHrSequence(client, orgId, 'CONTRACT', 'CNT'));

    try {
      const created = await repo.insertEmployeeContract(client, {
        organizationId: orgId,
        employeeId,
        actorUserId: tenantContext.userId || null,
        approvedBy: tenantContext.userId || null,
        ...payload,
        contractNumber
      });
      await emitHrAudit(client, tenantContext, {
        action: 'HR_CONTRACT_CREATED',
        entityType: 'employee_contract',
        auditEntityType: 'CONTRACT',
        entityId: created.id,
        documentNumber: created.contractNumber,
        summary: `Issued compensation contract ${created.contractNumber} (${created.currencyCode} ${created.baseSalary}) for ${emp.employeeCode}`,
        outboxEventType: 'hr.contract.created',
        outboxPayload: { employeeId, contractId: created.id },
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Contract number ${contractNumber} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function listLifecycleEvents({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
  });
  const capabilities = await resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listLifecycleEvents(client, tenantContext.organizationId, filters);
    if (capabilities.canViewCompensation) return rows;
    return rows.map((ev) => ({
      ...ev,
      newBaseSalary: null,
      newAllowancesAmount: null
    }));
  });
}

async function createLifecycleEvent({
  pool,
  tenantContext,
  tenantCache = null,
  employeeId,
  payload,
  context = {}
}) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_LIFECYCLE_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executeCreate = async () => {
      const emp = await repo.findEmployeeById(client, orgId, employeeId);
      if (!emp) throw new NotFoundError('Employee record not found.');

      if (payload.targetDepartmentId) {
        const d = await repo.findDepartmentById(client, orgId, payload.targetDepartmentId);
        if (!d) throw new NotFoundError(`Department ${payload.targetDepartmentId} not found.`);
      }
      if (payload.targetPositionId) {
        const p = await repo.findPositionById(client, orgId, payload.targetPositionId);
        if (!p) throw new NotFoundError(`HR position ${payload.targetPositionId} not found.`);
      }
      if (payload.targetManagerEmployeeId) {
        const allEmps = await repo.listEmployees(client, orgId, { includeArchived: true });
        domain.assertNoManagerCycle(employeeId, payload.targetManagerEmployeeId, allEmps);
      }

      const eventNumber = await repo.allocateHrSequence(client, orgId, 'LIFECYCLE_EVENT', 'HRL');
      const created = await repo.insertLifecycleEvent(client, {
        organizationId: orgId,
        employeeId,
        eventNumber,
        actorUserId: tenantContext.userId || null,
        status: payload.submitImmediately ? 'SUBMITTED' : 'DRAFT',
        ...payload
      });

      await emitHrAudit(client, tenantContext, {
        action: 'HR_LIFECYCLE_EVENT_CREATED',
        entityType: 'employee_lifecycle_event',
        auditEntityType: 'LIFECYCLE_EVENT',
        entityId: created.id,
        documentNumber: created.eventNumber,
        summary: `Submitted HR lifecycle ${created.eventType} (${created.eventNumber}) for ${emp.employeeCode}`,
        outboxEventType: 'hr.lifecycle.submitted',
        outboxPayload: {
          lifecycleEventId: created.id,
          eventType: created.eventType,
          employeeId
        },
        context
      });
      return created;
    };

    if (payload.idempotencyKey) {
      const idem = await runWithHrIdempotency(client, tenantContext, {
        operationScope: 'HR_LIFECYCLE_CREATE',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: { employeeId, ...payload },
        responseStatus: 201,
        execute: executeCreate
      });
      return idem.data;
    }

    return executeCreate();
  });
}

async function decideLifecycleEvent({
  pool,
  tenantContext,
  tenantCache = null,
  eventId,
  payload,
  context = {}
}) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_LIFECYCLE_APPROVE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findLifecycleEventById(client, orgId, eventId);
    if (!existing) throw new NotFoundError('HR lifecycle event not found.');
    assertVersion(existing.version, payload.expectedVersion, 'HR lifecycle event');
    domain.assertLifecycleEventDecidable(existing, tenantContext.userId);

    if (payload.decision === 'REJECT') {
      const rejected = await repo.markLifecycleEventRejected(client, orgId, eventId, {
        actorUserId: tenantContext.userId || null,
        reason: payload.reason
      });
      await emitHrAudit(client, tenantContext, {
        action: 'HR_LIFECYCLE_EVENT_REJECTED',
        entityType: 'employee_lifecycle_event',
        auditEntityType: 'LIFECYCLE_EVENT',
        entityId: rejected.id,
        documentNumber: rejected.eventNumber,
        summary: `Rejected HR lifecycle event ${rejected.eventNumber}: ${payload.reason || ''}`,
        context
      });
      return rejected;
    }

    const emp = await repo.findEmployeeById(client, orgId, existing.employeeId);
    if (!emp) throw new NotFoundError('Employee record not found.');

    const updates = domain.resolveLifecycleUpdates(emp, existing);
    if (updates.positionId && updates.positionId !== emp.positionId) {
      const pos = await repo.findPositionById(client, orgId, updates.positionId);
      if (pos) {
        const cnt = await repo.countActiveEmployeesInPosition(client, orgId, pos.id, emp.id);
        domain.assertPositionHeadcountCapacity(pos, cnt, true);
      }
    }

    await repo.updateEmployee(client, orgId, emp.id, {
      ...updates,
      actorUserId: tenantContext.userId || null
    });

    if (existing.newBaseSalary !== null && existing.newBaseSalary !== undefined) {
      const cntNo = await repo.allocateHrSequence(client, orgId, 'CONTRACT', 'CNT');
      await repo.insertEmployeeContract(client, {
        organizationId: orgId,
        employeeId: emp.id,
        contractNumber: cntNo,
        contractType: 'PERMANENT',
        currencyCode: existing.currencyCode || 'PKR',
        baseSalary: existing.newBaseSalary,
        allowancesAmount: existing.newAllowancesAmount || '0.0000',
        payFrequency: 'MONTHLY',
        effectiveFrom: existing.effectiveDate,
        notes: `Updated via lifecycle event ${existing.eventNumber}`,
        actorUserId: existing.createdBy || null,
        approvedBy: tenantContext.userId || null
      });
    }

    const applied = await repo.markLifecycleEventApplied(
      client,
      orgId,
      eventId,
      tenantContext.userId || null
    );

    await emitHrAudit(client, tenantContext, {
      action: 'HR_LIFECYCLE_EVENT_APPLIED',
      entityType: 'employee_lifecycle_event',
      auditEntityType: 'LIFECYCLE_EVENT',
      entityId: applied.id,
      documentNumber: applied.eventNumber,
      summary: `Approved & applied HR lifecycle event ${applied.eventNumber} (${applied.eventType})`,
      outboxEventType: 'hr.lifecycle.applied',
      outboxPayload: {
        lifecycleEventId: applied.id,
        eventType: applied.eventType,
        employeeId: emp.id
      },
      context
    });

    return applied;
  });
}

async function getHrSummaryReport({ pool, tenantContext, tenantCache = null }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
  });
  const capabilities = await resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const employees = await repo.listEmployees(client, orgId, { includeArchived: true });
    const contracts = capabilities.canViewCompensation
      ? await repo.listEmployeeContracts(client, orgId)
      : [];
    const summary = domain.computeHeadcountSummary(employees, contracts);
    if (!capabilities.canViewCompensation) {
      summary.totalBaseSalary = null;
      summary.totalAllowances = null;
      summary.totalMonthlyPayrollCommitment = null;
    }
    return {
      summary,
      compensationIncluded: capabilities.canViewCompensation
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

async function exportHrDirectoryCsv({
  pool,
  tenantContext,
  tenantCache = null,
  filters = {},
  context = {}
}) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_EXPORT
  });
  const capabilities = await resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const employees = await repo.listEmployees(client, orgId, filters);

    const headers = [
      'EmployeeCode',
      'FullName',
      'Department',
      'Position',
      'EmploymentType',
      'Status',
      'HireDate'
    ];
    if (capabilities.canViewPersonal) {
      headers.push('NationalId', 'PersonalPhone');
    }

    const csvRows = employees.map((emp) => {
      const cells = [
        emp.employeeCode,
        emp.fullName,
        emp.departmentName || '',
        emp.positionTitle || '',
        emp.employmentType,
        emp.employmentStatus,
        emp.hireDate
      ];
      if (capabilities.canViewPersonal) {
        cells.push(emp.nationalIdNumber || '', emp.personalPhone || '');
      }
      return cells.map(escapeCsvCell).join(',');
    });

    const csv = [headers.join(','), ...csvRows].join('\n');

    await emitHrAudit(client, tenantContext, {
      action: 'HR_DIRECTORY_EXPORTED',
      entityType: 'hr_report',
      auditEntityType: 'REPORT',
      entityId: orgId,
      summary: `Exported HR employee directory CSV (${employees.length} records)`,
      outboxEventType: 'hr.directory.exported',
      outboxPayload: { count: employees.length, personalIncluded: capabilities.canViewPersonal },
      context
    });

    return {
      filename: 'hr-employee-directory.csv',
      mimeType: 'text/csv',
      rowCount: employees.length,
      csv
    };
  });
}

async function listHrAuditEvents({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listHrAuditEvents(client, tenantContext.organizationId, query)
  );
}

module.exports = {
  listEmployeeContracts,
  createEmployeeContract,
  listLifecycleEvents,
  createLifecycleEvent,
  decideLifecycleEvent,
  getHrSummaryReport,
  exportHrDirectoryCsv,
  listHrAuditEvents
};
