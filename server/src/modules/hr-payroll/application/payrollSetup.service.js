'use strict';

const { PERMISSIONS, ERROR_CODES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { ConflictError, NotFoundError, ValidationError } = require('../../../utils/errors');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizePayroll, emitPayrollAudit } = require('./payrollSupport');

async function getControlSettings({ pool, tenantContext, tenantCache = null }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.getControlSettings(client, tenantContext.organizationId)
  );
}

async function upsertControlSettings({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.getControlSettings(client, orgId);
    if (existing) {
      assertVersion(existing.version, payload.expectedVersion, 'payroll control settings');
    }

    const acctFields = [
      'payrollExpenseAccountId',
      'payrollPayableAccountId',
      'taxWithheldAccountId',
      'deductionPayableAccountId',
      'loanReceivableAccountId',
      'disbursementBankGlAccountId'
    ];
    for (const f of acctFields) {
      if (payload[f]) {
        const gl = await repo.findGlAccountById(client, orgId, payload[f]);
        if (!gl || gl.status !== 'ACTIVE') {
          throw new NotFoundError(`Active GL account ${payload[f]} (${f}) not found.`);
        }
      }
    }

    const saved = await repo.upsertControlSettings(client, {
      organizationId: orgId,
      actorUserId: tenantContext.userId || null,
      ...payload
    });

    await emitPayrollAudit(client, tenantContext, {
      action: 'HR_PAYROLL_CONTROL_UPDATED',
      entityType: 'hr_payroll_control_settings',
      auditEntityType: 'CONTROL',
      entityId: saved.id,
      summary: `Configured Payroll GL accounts (${saved.currencyCode}, rounding=${saved.roundingMode})`,
      context
    });
    return saved;
  });
}

async function listComponents({ pool, tenantContext, tenantCache = null }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listComponents(client, tenantContext.organizationId)
  );
}

async function createComponent({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    try {
      const created = await repo.insertComponent(client, {
        organizationId: tenantContext.organizationId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitPayrollAudit(client, tenantContext, {
        action: 'HR_PAYROLL_COMPONENT_CREATED',
        entityType: 'hr_payroll_component',
        auditEntityType: 'COMPONENT',
        entityId: created.id,
        documentNumber: created.componentCode,
        summary: `Created pay component ${created.componentCode} (${created.componentType}, ${created.calculationMethod})`,
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Component code ${payload.componentCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function listStructures({ pool, tenantContext, tenantCache = null }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listStructures(client, tenantContext.organizationId)
  );
}

async function createStructure({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const seenComp = new Set();
    const seenSeq = new Set();
    for (const item of payload.items || []) {
      if (seenComp.has(item.componentId)) {
        throw new ValidationError('Duplicate componentId in salary structure items.');
      }
      if (seenSeq.has(item.sequenceNo)) {
        throw new ValidationError(`Duplicate sequenceNo ${item.sequenceNo} in salary structure.`);
      }
      seenComp.add(item.componentId);
      seenSeq.add(item.sequenceNo);
      const comp = await repo.findComponentById(client, orgId, item.componentId);
      if (!comp) throw new NotFoundError(`Payroll component ${item.componentId} not found.`);
    }

    try {
      const created = await repo.insertStructure(client, {
        organizationId: orgId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitPayrollAudit(client, tenantContext, {
        action: 'HR_SALARY_STRUCTURE_CREATED',
        entityType: 'hr_salary_structure',
        auditEntityType: 'STRUCTURE',
        entityId: created.id,
        documentNumber: created.structureCode,
        summary: `Created salary structure ${created.structureCode} with ${(created.items || []).length} component(s)`,
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Salary structure ${payload.structureCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function listEmployeeLoans({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listEmployeeLoans(client, tenantContext.organizationId, filters)
  );
}

async function createEmployeeLoan({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const empMatches = await repo.findEmployeesForPayroll(client, orgId, {
      employeeIds: [payload.employeeId],
      includeTerminated: false
    });
    if (empMatches.length === 0) {
      throw new NotFoundError(`Active employee ${payload.employeeId} not found.`);
    }

    const loanNumber = await repo.allocatePayrollSequence(client, orgId, 'EMPLOYEE_LOAN', 'PLN');
    const created = await repo.insertEmployeeLoan(client, {
      organizationId: orgId,
      loanNumber,
      actorUserId: tenantContext.userId || null,
      ...payload
    });
    await emitPayrollAudit(client, tenantContext, {
      action: 'HR_EMPLOYEE_LOAN_CREATED',
      entityType: 'hr_employee_loan',
      auditEntityType: 'LOAN',
      entityId: created.id,
      documentNumber: created.loanNumber,
      summary: `Issued employee loan ${created.loanNumber} (${created.currencyCode} ${created.principalAmount})`,
      context
    });
    return created;
  });
}

async function listPayPeriods({ pool, tenantContext, tenantCache = null }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPayPeriods(client, tenantContext.organizationId)
  );
}

async function createPayPeriod({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.timesheetSnapshotId) {
      const lines = await repo.findLockedTimesheetSnapshotLines(
        client,
        orgId,
        payload.timesheetSnapshotId
      );
      if (lines === null) {
        throw new NotFoundError(`Timesheet snapshot ${payload.timesheetSnapshotId} not found.`);
      }
    }

    try {
      const created = await repo.insertPayPeriod(client, {
        organizationId: orgId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitPayrollAudit(client, tenantContext, {
        action: 'HR_PAY_PERIOD_CREATED',
        entityType: 'hr_pay_period',
        auditEntityType: 'PAY_PERIOD',
        entityId: created.id,
        documentNumber: created.periodCode,
        summary: `Created pay period ${created.periodCode} (${created.periodStart}..${created.periodEnd})`,
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Pay period ${payload.periodCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

module.exports = {
  getControlSettings,
  upsertControlSettings,
  listComponents,
  createComponent,
  listStructures,
  createStructure,
  listEmployeeLoans,
  createEmployeeLoan,
  listPayPeriods,
  createPayPeriod
};
