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
  resolveEmployeeViewCapabilities
} = require('./hrSupport');

async function validateOrgRefsInTx(client, orgId, payload, currentEmployeeId = null) {
  if (payload.companyId) {
    const c = await repo.findCompanyById(client, orgId, payload.companyId);
    if (!c) throw new NotFoundError(`Company ${payload.companyId} not found.`);
  }
  if (payload.branchId) {
    const b = await repo.findBranchById(client, orgId, payload.branchId);
    if (!b) throw new NotFoundError(`Branch ${payload.branchId} not found.`);
  }
  if (payload.departmentId) {
    const d = await repo.findDepartmentById(client, orgId, payload.departmentId);
    if (!d) throw new NotFoundError(`Department ${payload.departmentId} not found.`);
  }
  if (payload.userId) {
    const membership = await repo.findOrgMembershipByUserId(client, orgId, payload.userId);
    if (!membership || membership.status !== 'ACTIVE') {
      throw new NotFoundError(`Active organization member ${payload.userId} not found.`);
    }
  }
  if (payload.positionId) {
    const pos = await repo.findPositionById(client, orgId, payload.positionId);
    if (!pos) throw new NotFoundError(`HR position ${payload.positionId} not found.`);
    const cnt = await repo.countActiveEmployeesInPosition(
      client,
      orgId,
      payload.positionId,
      currentEmployeeId
    );
    domain.assertPositionHeadcountCapacity(pos, cnt, true);
  }
  if (payload.managerEmployeeId) {
    const mgr = await repo.findEmployeeById(client, orgId, payload.managerEmployeeId);
    if (!mgr) throw new NotFoundError(`Manager employee ${payload.managerEmployeeId} not found.`);
    const allEmps = await repo.listEmployees(client, orgId, { includeArchived: true });
    domain.assertNoManagerCycle(currentEmployeeId, payload.managerEmployeeId, allEmps);
  }
}

async function listDepartments({ pool, tenantContext, tenantCache = null }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listActiveDepartments(client, tenantContext.organizationId)
  );
}

async function listPositions({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPositions(client, tenantContext.organizationId, filters)
  );
}

async function createPosition({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.departmentId) {
      const dept = await repo.findDepartmentById(client, orgId, payload.departmentId);
      if (!dept) throw new NotFoundError(`Department ${payload.departmentId} not found.`);
    }

    try {
      const created = await repo.insertPosition(client, {
        organizationId: orgId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitHrAudit(client, tenantContext, {
        action: 'HR_POSITION_CREATED',
        entityType: 'hr_position',
        auditEntityType: 'POSITION',
        entityId: created.id,
        documentNumber: created.positionCode,
        summary: `Created HR position ${created.positionCode} (${created.title})`,
        newState: created,
        outboxEventType: 'hr.position.created',
        outboxPayload: { positionId: created.id, positionCode: created.positionCode },
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Position code ${payload.positionCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function updatePosition({
  pool,
  tenantContext,
  tenantCache = null,
  positionId,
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
    const existing = await repo.findPositionById(client, orgId, positionId);
    if (!existing) throw new NotFoundError('HR position not found.');
    assertVersion(existing.version, payload.expectedVersion, 'HR position');

    if (payload.departmentId) {
      const dept = await repo.findDepartmentById(client, orgId, payload.departmentId);
      if (!dept) throw new NotFoundError(`Department ${payload.departmentId} not found.`);
    }

    const updated = await repo.updatePosition(client, orgId, positionId, {
      ...payload,
      actorUserId: tenantContext.userId || null
    });
    await emitHrAudit(client, tenantContext, {
      action: 'HR_POSITION_UPDATED',
      entityType: 'hr_position',
      auditEntityType: 'POSITION',
      entityId: updated.id,
      documentNumber: updated.positionCode,
      summary: `Updated HR position ${updated.positionCode}`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function listSkills({ pool, tenantContext, tenantCache = null }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listSkills(client, tenantContext.organizationId)
  );
}

async function createSkill({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    try {
      const created = await repo.insertSkill(client, {
        organizationId: tenantContext.organizationId,
        actorUserId: tenantContext.userId || null,
        ...payload
      });
      await emitHrAudit(client, tenantContext, {
        action: 'HR_SKILL_CREATED',
        entityType: 'hr_skill',
        auditEntityType: 'SKILL',
        entityId: created.id,
        documentNumber: created.skillCode,
        summary: `Created HR skill ${created.skillCode} (${created.name})`,
        newState: created,
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Skill code ${payload.skillCode} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function listEmployees({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
  });
  const capabilities = await resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listEmployees(client, tenantContext.organizationId, filters);
    return rows.map((emp) => domain.redactEmployeeProfile(emp, capabilities));
  });
}

async function getEmployeeById({ pool, tenantContext, tenantCache = null, employeeId }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
  });
  const capabilities = await resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const emp = await repo.findEmployeeById(client, orgId, employeeId);
    if (!emp) throw new NotFoundError('Employee record not found.');

    emp.skills = await repo.listEmployeeSkills(client, orgId, employeeId);
    if (capabilities.canViewPersonal) {
      emp.emergencyContacts = await repo.listEmergencyContacts(client, orgId, employeeId);
    }
    if (capabilities.canViewCompensation) {
      emp.contracts = await repo.listEmployeeContracts(client, orgId, employeeId);
    }
    if (capabilities.canViewDocuments) {
      emp.documents = await repo.listEmployeeDocuments(client, orgId, employeeId);
    }

    return domain.redactEmployeeProfile(emp, capabilities);
  });
}

async function createEmployee({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeHr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_EMPLOYEES_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  const capabilities = await resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    await validateOrgRefsInTx(client, orgId, payload, null);

    const employeeCode =
      payload.employeeCode || (await repo.allocateHrSequence(client, orgId, 'EMPLOYEE', 'EMP'));

    try {
      const created = await repo.insertEmployee(client, {
        organizationId: orgId,
        actorUserId: tenantContext.userId || null,
        ...payload,
        employeeCode
      });
      await emitHrAudit(client, tenantContext, {
        action: 'HR_EMPLOYEE_CREATED',
        entityType: 'employee',
        auditEntityType: 'EMPLOYEE',
        entityId: created.id,
        documentNumber: created.employeeCode,
        summary: `Created employee profile ${created.employeeCode} (${created.fullName})`,
        newState: {
          id: created.id,
          employeeCode: created.employeeCode,
          fullName: created.fullName,
          employmentStatus: created.employmentStatus
        },
        outboxEventType: 'hr.employee.created',
        outboxPayload: { employeeId: created.id, employeeCode: created.employeeCode },
        context
      });
      return domain.redactEmployeeProfile(created, capabilities);
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Employee code or linked user already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function updateEmployee({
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
  const capabilities = await resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findEmployeeById(client, orgId, employeeId);
    if (!existing) throw new NotFoundError('Employee record not found.');
    assertVersion(existing.version, payload.expectedVersion, 'employee record');

    await validateOrgRefsInTx(client, orgId, payload, employeeId);

    const updated = await repo.updateEmployee(client, orgId, employeeId, {
      ...payload,
      actorUserId: tenantContext.userId || null
    });
    await emitHrAudit(client, tenantContext, {
      action: 'HR_EMPLOYEE_UPDATED',
      entityType: 'employee',
      auditEntityType: 'EMPLOYEE',
      entityId: updated.id,
      documentNumber: updated.employeeCode,
      summary: `Updated employee profile ${updated.employeeCode}`,
      outboxEventType: 'hr.employee.updated',
      outboxPayload: { employeeId: updated.id, employeeCode: updated.employeeCode },
      context
    });
    return domain.redactEmployeeProfile(updated, capabilities);
  });
}

async function archiveOrRestoreEmployee({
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
  const capabilities = await resolveEmployeeViewCapabilities({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findEmployeeById(client, orgId, employeeId);
    if (!existing) throw new NotFoundError('Employee record not found.');
    assertVersion(existing.version, payload.expectedVersion, 'employee record');

    const archive = payload.action === 'ARCHIVE';
    const updated = await repo.archiveOrRestoreEmployee(client, orgId, employeeId, {
      archive,
      actorUserId: tenantContext.userId || null
    });

    await emitHrAudit(client, tenantContext, {
      action: archive ? 'HR_EMPLOYEE_ARCHIVED' : 'HR_EMPLOYEE_RESTORED',
      entityType: 'employee',
      auditEntityType: 'EMPLOYEE',
      entityId: updated.id,
      documentNumber: updated.employeeCode,
      summary: `${archive ? 'Archived' : 'Restored'} employee profile ${updated.employeeCode}`,
      context
    });
    return domain.redactEmployeeProfile(updated, capabilities);
  });
}

async function addEmergencyContact({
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

    const created = await repo.insertEmergencyContact(client, {
      organizationId: orgId,
      employeeId,
      actorUserId: tenantContext.userId || null,
      ...payload
    });
    await emitHrAudit(client, tenantContext, {
      action: 'HR_EMERGENCY_CONTACT_ADDED',
      entityType: 'employee',
      auditEntityType: 'EMPLOYEE',
      entityId: employeeId,
      documentNumber: emp.employeeCode,
      summary: `Added emergency contact ${created.contactName} (${created.relationship})`,
      context
    });
    return created;
  });
}

async function assignEmployeeSkill({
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
    const skill = await repo.findSkillById(client, orgId, payload.skillId);
    if (!skill) throw new NotFoundError(`HR skill ${payload.skillId} not found.`);

    const saved = await repo.upsertEmployeeSkill(client, {
      organizationId: orgId,
      employeeId,
      actorUserId: tenantContext.userId || null,
      ...payload
    });
    await emitHrAudit(client, tenantContext, {
      action: 'HR_EMPLOYEE_SKILL_ASSIGNED',
      entityType: 'employee',
      auditEntityType: 'SKILL',
      entityId: employeeId,
      documentNumber: emp.employeeCode,
      summary: `Assigned skill ${skill.skillCode} (${payload.proficiencyLevel}) to ${emp.employeeCode}`,
      context
    });
    return saved;
  });
}

async function attachEmployeeDocument({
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
    const doc = await repo.findDocumentById(client, orgId, payload.documentId);
    if (!doc) throw new NotFoundError(`Document ${payload.documentId} not found.`);

    const attached = await repo.insertEmployeeDocument(client, {
      organizationId: orgId,
      employeeId,
      actorUserId: tenantContext.userId || null,
      ...payload
    });
    await emitHrAudit(client, tenantContext, {
      action: 'HR_EMPLOYEE_DOCUMENT_ATTACHED',
      entityType: 'employee_document',
      auditEntityType: 'DOCUMENT',
      entityId: attached.id,
      documentNumber: emp.employeeCode,
      summary: `Attached ${payload.documentCategory} document "${doc.title}" to ${emp.employeeCode}`,
      context
    });
    return attached;
  });
}

module.exports = {
  listDepartments,
  listPositions,
  createPosition,
  updatePosition,
  listSkills,
  createSkill,
  listEmployees,
  getEmployeeById,
  createEmployee,
  updateEmployee,
  archiveOrRestoreEmployee,
  addEmergencyContact,
  assignEmployeeSkill,
  attachEmployeeDocument
};
