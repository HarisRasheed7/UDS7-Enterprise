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
  return unwrap('/quality/overview', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPlans(tenantContext, query = {}, options = {}) {
  return unwrap('/quality/plans', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getPlanById(tenantContext, planId, options = {}) {
  return unwrap(`/quality/plans/${planId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPlan(tenantContext, payload, options = {}) {
  return unwrap('/quality/plans', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listInspections(tenantContext, query = {}, options = {}) {
  return unwrap('/quality/inspections', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getInspectionById(tenantContext, inspectionId, options = {}) {
  return unwrap(`/quality/inspections/${inspectionId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createInspection(tenantContext, payload, options = {}) {
  return unwrap('/quality/inspections', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function recordInspectionResults(tenantContext, inspectionId, payload, options = {}) {
  return unwrap(`/quality/inspections/${inspectionId}/results`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function approveDisposition(tenantContext, inspectionId, payload, options = {}) {
  return unwrap(`/quality/inspections/${inspectionId}/disposition`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getCertificateOfAnalysis(tenantContext, inspectionId, options = {}) {
  return unwrap(`/quality/inspections/${inspectionId}/certificate`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getInspectionsExportUrl() {
  return `${resolveApiBaseUrl()}/quality/inspections/export`;
}

export function listQualityHolds(tenantContext, query = {}, options = {}) {
  return unwrap('/quality/holds', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createQualityHold(tenantContext, payload, options = {}) {
  return unwrap('/quality/holds', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function resolveQualityHold(tenantContext, holdId, payload, options = {}) {
  return unwrap(`/quality/holds/${holdId}/resolve`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listNcrs(tenantContext, query = {}, options = {}) {
  return unwrap('/quality/ncr', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getNcrById(tenantContext, ncrId, options = {}) {
  return unwrap(`/quality/ncr/${ncrId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createNcr(tenantContext, payload, options = {}) {
  return unwrap('/quality/ncr', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateNcr(tenantContext, ncrId, payload, options = {}) {
  return unwrap(`/quality/ncr/${ncrId}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listCapas(tenantContext, query = {}, options = {}) {
  return unwrap('/quality/capa', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createCapa(tenantContext, ncrId, payload, options = {}) {
  return unwrap(`/quality/ncr/${ncrId}/capa`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateCapa(tenantContext, capaId, payload, options = {}) {
  return unwrap(`/quality/capa/${capaId}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/quality/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
