'use strict';

const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');

function assertNoManagerCycle(employeeId, candidateManagerId, employeeRows = []) {
  if (!candidateManagerId) return;
  if (employeeId && candidateManagerId === employeeId) {
    throw new BusinessRuleError('An employee cannot be assigned as their own reporting manager.');
  }

  if (!employeeId) return;

  const managerById = new Map(
    (employeeRows || []).map((e) => [e.id, e.managerEmployeeId || e.manager_employee_id || null])
  );

  let cursor = candidateManagerId;
  const visited = new Set([employeeId]);
  while (cursor) {
    if (visited.has(cursor)) {
      throw new BusinessRuleError('Circular manager reporting hierarchy detected.');
    }
    visited.add(cursor);
    cursor = managerById.get(cursor) || null;
  }
}

function assertPositionHeadcountCapacity(position, currentActiveCount, addingOne = true) {
  if (!position) return;
  if (position.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Position ${position.positionCode} is ${position.status}; only ACTIVE positions can accept placements.`
    );
  }
  if (position.headcountLimit !== null && position.headcountLimit !== undefined && addingOne) {
    if (Number(currentActiveCount) >= Number(position.headcountLimit)) {
      throw new BusinessRuleError(
        `Position ${position.positionCode} has reached its headcount limit of ${position.headcountLimit}.`
      );
    }
  }
}

function assertLifecycleEventDecidable(event, actorUserId) {
  if (!event) {
    throw new BusinessRuleError('Lifecycle event is missing.');
  }
  if (!['DRAFT', 'SUBMITTED'].includes(event.status)) {
    throw new BusinessRuleError(
      `Lifecycle event ${event.eventNumber} cannot be decided from status ${event.status}.`
    );
  }
  if (actorUserId && (event.createdBy === actorUserId || event.submittedBy === actorUserId)) {
    throw new ForbiddenError(
      `Segregation of Duties (SOD_HR_LIFECYCLE_APPROVAL): submitter/creator cannot self-approve lifecycle event ${event.eventNumber}.`
    );
  }
}

function resolveLifecycleUpdates(employee, event) {
  const updates = {
    departmentId: event.targetDepartmentId || employee.departmentId || null,
    positionId: event.targetPositionId || employee.positionId || null,
    managerEmployeeId:
      event.targetManagerEmployeeId !== undefined && event.targetManagerEmployeeId !== null
        ? event.targetManagerEmployeeId
        : employee.managerEmployeeId || null,
    employmentStatus: event.targetEmploymentStatus || employee.employmentStatus,
    terminationDate: employee.terminationDate || null
  };

  switch (event.eventType) {
    case 'PROBATION_CONFIRM':
      updates.employmentStatus = event.targetEmploymentStatus || 'ACTIVE';
      break;
    case 'SUSPENSION':
      updates.employmentStatus = event.targetEmploymentStatus || 'SUSPENDED';
      break;
    case 'LEAVE_STATUS':
      updates.employmentStatus = event.targetEmploymentStatus || 'ON_LEAVE';
      break;
    case 'TERMINATION':
      updates.employmentStatus = 'TERMINATED';
      updates.terminationDate = event.effectiveDate;
      break;
    case 'REHIRE':
      updates.employmentStatus = event.targetEmploymentStatus || 'ACTIVE';
      updates.terminationDate = null;
      break;
    default:
      break;
  }

  return updates;
}

module.exports = {
  assertNoManagerCycle,
  assertPositionHeadcountCapacity,
  assertLifecycleEventDecidable,
  resolveLifecycleUpdates
};
