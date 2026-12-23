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

export function listShifts(tenantContext, options = {}) {
  return unwrap('/hr-time/shifts', { method: 'GET', ...scopeHeaders(tenantContext), ...options });
}

export function createShift(tenantContext, payload, options = {}) {
  return unwrap('/hr-time/shifts', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSchedules(tenantContext, query = {}, options = {}) {
  return unwrap('/hr-time/schedules', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createSchedule(tenantContext, payload, options = {}) {
  return unwrap('/hr-time/schedules', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listHolidays(tenantContext, options = {}) {
  return unwrap('/hr-time/holidays', { method: 'GET', ...scopeHeaders(tenantContext), ...options });
}

export function createHoliday(tenantContext, payload, options = {}) {
  return unwrap('/hr-time/holidays', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listAttendance(tenantContext, query = {}, options = {}) {
  return unwrap('/hr-time/attendance', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function captureAttendance(tenantContext, payload, options = {}) {
  return unwrap('/hr-time/attendance', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideAttendance(tenantContext, attendanceId, payload, options = {}) {
  return unwrap(`/hr-time/attendance/${attendanceId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listLeaveTypes(tenantContext, options = {}) {
  return unwrap('/hr-time/leave-types', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createLeaveType(tenantContext, payload, options = {}) {
  return unwrap('/hr-time/leave-types', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listLeaveBalances(tenantContext, query = {}, options = {}) {
  return unwrap('/hr-time/leave-balances', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function allocateLeaveBalance(tenantContext, payload, options = {}) {
  return unwrap('/hr-time/leave-balances', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listLeaveRequests(tenantContext, query = {}, options = {}) {
  return unwrap('/hr-time/leave-requests', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createLeaveRequest(tenantContext, payload, options = {}) {
  return unwrap('/hr-time/leave-requests', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideLeaveRequest(tenantContext, requestId, payload, options = {}) {
  return unwrap(`/hr-time/leave-requests/${requestId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPayrollSnapshots(tenantContext, options = {}) {
  return unwrap('/hr-time/payroll-snapshots', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPayrollSnapshot(tenantContext, payload, options = {}) {
  return unwrap('/hr-time/payroll-snapshots', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTimeAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/hr-time/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
