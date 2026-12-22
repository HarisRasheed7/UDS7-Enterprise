import { apiRequest } from './apiClient';

function scopeHeaders(tenantContext) {
  if (!tenantContext) return {};
  return {
    organizationId: tenantContext.organizationId || null,
    companyId: tenantContext.companyId || null,
    branchId: tenantContext.branchId || null
  };
}

async function unwrap(path, options) {
  const res = await apiRequest(path, options);
  return res?.data ?? null;
}

export function listDepartments(tenantContext, options = {}) {
  return unwrap('/hr/departments', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPositions(tenantContext, query = {}, options = {}) {
  return unwrap('/hr/positions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPosition(tenantContext, payload, options = {}) {
  return unwrap('/hr/positions', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSkills(tenantContext, options = {}) {
  return unwrap('/hr/skills', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createSkill(tenantContext, payload, options = {}) {
  return unwrap('/hr/skills', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listEmployees(tenantContext, query = {}, options = {}) {
  return unwrap('/hr/employees', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getEmployeeById(tenantContext, employeeId, options = {}) {
  return unwrap(`/hr/employees/${employeeId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createEmployee(tenantContext, payload, options = {}) {
  return unwrap('/hr/employees', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function archiveOrRestoreEmployee(tenantContext, employeeId, payload, options = {}) {
  return unwrap(`/hr/employees/${employeeId}/archive-restore`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function addEmergencyContact(tenantContext, employeeId, payload, options = {}) {
  return unwrap(`/hr/employees/${employeeId}/emergency-contacts`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function assignEmployeeSkill(tenantContext, employeeId, payload, options = {}) {
  return unwrap(`/hr/employees/${employeeId}/skills`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listContracts(tenantContext, query = {}, options = {}) {
  return unwrap('/hr/contracts', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createEmployeeContract(tenantContext, employeeId, payload, options = {}) {
  return unwrap(`/hr/employees/${employeeId}/contracts`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listLifecycleEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/hr/lifecycle-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createLifecycleEvent(tenantContext, employeeId, payload, options = {}) {
  return unwrap(`/hr/employees/${employeeId}/lifecycle-events`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideLifecycleEvent(tenantContext, eventId, payload, options = {}) {
  return unwrap(`/hr/lifecycle-events/${eventId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getHrSummaryReport(tenantContext, options = {}) {
  return unwrap('/hr/reports/summary', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listHrAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/hr/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
