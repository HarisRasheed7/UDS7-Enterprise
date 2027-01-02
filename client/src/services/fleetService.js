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

export function getOverview(tenantContext, options = {}) {
  return unwrap('/fleet/overview', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createComplianceRule(tenantContext, payload, options = {}) {
  return unwrap('/fleet/compliance-rules', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createVehicle(tenantContext, payload, options = {}) {
  return unwrap('/fleet/vehicles', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateVehicle(tenantContext, vehicleId, payload, options = {}) {
  return unwrap(`/fleet/vehicles/${vehicleId}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function addVehicleDocument(tenantContext, vehicleId, payload, options = {}) {
  return unwrap(`/fleet/vehicles/${vehicleId}/documents`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createDriver(tenantContext, payload, options = {}) {
  return unwrap('/fleet/drivers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createAssignment(tenantContext, payload, options = {}) {
  return unwrap('/fleet/assignments', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function completeAssignment(tenantContext, assignmentId, payload = {}, options = {}) {
  return unwrap(`/fleet/assignments/${assignmentId}/complete`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createTrip(tenantContext, payload, options = {}) {
  return unwrap('/fleet/trips', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function startTrip(tenantContext, tripId, payload = {}, options = {}) {
  return unwrap(`/fleet/trips/${tripId}/start`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function completeTrip(tenantContext, tripId, payload, options = {}) {
  return unwrap(`/fleet/trips/${tripId}/complete`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createInspectionOrIncident(tenantContext, payload, options = {}) {
  return unwrap('/fleet/inspections-incidents', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function resolveInspectionOrIncident(tenantContext, recordId, payload, options = {}) {
  return unwrap(`/fleet/inspections-incidents/${recordId}/resolve`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createFuelOrExpense(tenantContext, payload, options = {}) {
  return unwrap('/fleet/fuel-expenses', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideFuelOrExpense(tenantContext, entryId, payload, options = {}) {
  return unwrap(`/fleet/fuel-expenses/${entryId}/decision`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createMaintenanceSchedule(tenantContext, payload, options = {}) {
  return unwrap('/fleet/maintenance-schedules', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function completeMaintenanceSchedule(tenantContext, scheduleId, payload = {}, options = {}) {
  return unwrap(`/fleet/maintenance-schedules/${scheduleId}/complete`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/fleet/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getUtilizationCsvExportUrl() {
  return `${resolveApiBaseUrl()}/fleet/utilization-costs/export.csv`;
}
