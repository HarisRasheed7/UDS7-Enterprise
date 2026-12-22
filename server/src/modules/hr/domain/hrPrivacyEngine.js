'use strict';

const Decimal = require('decimal.js');

function toMoney4(value) {
  return new Decimal(value || 0).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

/**
 * Enforces field-level privacy masking per docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md (#62):
 * basic directory viewers never receive PII, bank settlement details, documents, or salaries.
 */
function redactEmployeeProfile(employee, capabilities = {}) {
  if (!employee) return null;

  const canPersonal = Boolean(capabilities.canViewPersonal);
  const canBank = Boolean(capabilities.canViewBank);
  const canComp = Boolean(capabilities.canViewCompensation);
  const canDocs = Boolean(capabilities.canViewDocuments);

  const sanitized = {
    id: employee.id,
    organizationId: employee.organizationId,
    userId: employee.userId || null,
    companyId: employee.companyId || null,
    branchId: employee.branchId || null,
    departmentId: employee.departmentId || null,
    departmentName: employee.departmentName || null,
    positionId: employee.positionId || null,
    positionTitle: employee.positionTitle || null,
    managerEmployeeId: employee.managerEmployeeId || null,
    managerName: employee.managerName || null,
    employeeCode: employee.employeeCode,
    fullName: employee.fullName,
    preferredName: employee.preferredName || null,
    workEmail: employee.workEmail || null,
    workPhone: employee.workPhone || null,
    employmentType: employee.employmentType,
    employmentStatus: employee.employmentStatus,
    hireDate: employee.hireDate,
    probationEndDate: employee.probationEndDate || null,
    terminationDate: employee.terminationDate || null,
    isArchived: Boolean(employee.isArchived),
    archivedAt: employee.archivedAt || null,
    version: employee.version,
    createdAt: employee.createdAt,
    updatedAt: employee.updatedAt,
    accessFlags: {
      personalVisible: canPersonal,
      bankVisible: canBank,
      compensationVisible: canComp,
      documentsVisible: canDocs
    }
  };

  if (canPersonal) {
    sanitized.dateOfBirth = employee.dateOfBirth || null;
    sanitized.nationalIdNumber = employee.nationalIdNumber || null;
    sanitized.gender = employee.gender || null;
    sanitized.maritalStatus = employee.maritalStatus || null;
    sanitized.personalEmail = employee.personalEmail || null;
    sanitized.personalPhone = employee.personalPhone || null;
    sanitized.homeAddress = employee.homeAddress || null;
    if (employee.emergencyContacts !== undefined) {
      sanitized.emergencyContacts = employee.emergencyContacts;
    }
  }

  if (canBank) {
    sanitized.bankName = employee.bankName || null;
    sanitized.bankAccountTitle = employee.bankAccountTitle || null;
    sanitized.bankAccountNumber = employee.bankAccountNumber || null;
    sanitized.bankIban = employee.bankIban || null;
  }

  if (employee.skills !== undefined) {
    sanitized.skills = employee.skills;
  }

  if (canComp && employee.contracts !== undefined) {
    sanitized.contracts = employee.contracts;
  }

  if (canDocs && employee.documents !== undefined) {
    sanitized.documents = employee.documents;
  }

  return sanitized;
}

function computeHeadcountSummary(employees = [], activeContracts = []) {
  let activeCount = 0;
  let probationCount = 0;
  let onboardingCount = 0;
  let onLeaveOrSuspended = 0;
  let terminatedOrArchived = 0;

  for (const emp of employees) {
    if (
      emp.isArchived ||
      emp.employmentStatus === 'ARCHIVED' ||
      emp.employmentStatus === 'TERMINATED'
    ) {
      terminatedOrArchived += 1;
    } else if (emp.employmentStatus === 'ACTIVE') {
      activeCount += 1;
    } else if (emp.employmentStatus === 'PROBATION') {
      probationCount += 1;
    } else if (emp.employmentStatus === 'ONBOARDING') {
      onboardingCount += 1;
    } else {
      onLeaveOrSuspended += 1;
    }
  }

  let totalBaseSalary = new Decimal(0);
  let totalAllowances = new Decimal(0);
  for (const c of activeContracts) {
    if (c.status === 'ACTIVE') {
      totalBaseSalary = totalBaseSalary.plus(new Decimal(c.baseSalary || 0));
      totalAllowances = totalAllowances.plus(new Decimal(c.allowancesAmount || 0));
    }
  }

  return {
    totalEmployees: employees.length,
    activeCount,
    probationCount,
    onboardingCount,
    onLeaveOrSuspended,
    terminatedOrArchived,
    totalBaseSalary: toMoney4(totalBaseSalary),
    totalAllowances: toMoney4(totalAllowances),
    totalMonthlyPayrollCommitment: toMoney4(totalBaseSalary.plus(totalAllowances))
  };
}

module.exports = {
  toMoney4,
  redactEmployeeProfile,
  computeHeadcountSummary
};
