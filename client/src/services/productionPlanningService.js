import { apiRequest, resolveApiBaseUrl } from './apiClient';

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

export function listCapacityCalendars(tenantContext, query = {}, options = {}) {
  return unwrap('/planning/capacity-calendars', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertCapacityCalendar(tenantContext, payload, options = {}) {
  return unwrap('/planning/capacity-calendars', {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listDemandPlans(tenantContext, query = {}, options = {}) {
  return unwrap('/planning/demand-plans', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createDemandPlan(tenantContext, payload, options = {}) {
  return unwrap('/planning/demand-plans', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSchedules(tenantContext, options = {}) {
  return unwrap('/planning/schedules', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getScheduleById(tenantContext, scheduleId, options = {}) {
  return unwrap(`/planning/schedules/${scheduleId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createSchedule(tenantContext, payload, options = {}) {
  return unwrap('/planning/schedules', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitSchedule(tenantContext, scheduleId, payload = {}, options = {}) {
  return unwrap(`/planning/schedules/${scheduleId}/submit`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideSchedule(tenantContext, scheduleId, payload, options = {}) {
  return unwrap(`/planning/schedules/${scheduleId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function replanSchedule(tenantContext, scheduleId, payload = {}, options = {}) {
  return unwrap(`/planning/schedules/${scheduleId}/replan`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reschedulePlannedOrder(tenantContext, plannedOrderId, payload, options = {}) {
  return unwrap(`/planning/planned-orders/${plannedOrderId}/reschedule`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function releasePlannedOrder(tenantContext, plannedOrderId, payload = {}, options = {}) {
  return unwrap(`/planning/planned-orders/${plannedOrderId}/release`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getScheduleExportUrl(scheduleId) {
  return `${resolveApiBaseUrl()}/planning/schedules/${scheduleId}/export`;
}

export function listPlanningAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/planning/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
