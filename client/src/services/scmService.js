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
  return unwrap('/scm/overview', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPolicies(tenantContext, query = {}, options = {}) {
  return unwrap('/scm/policies', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPolicy(tenantContext, payload, options = {}) {
  return unwrap('/scm/policies', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listRuns(tenantContext, query = {}, options = {}) {
  return unwrap('/scm/replenishment-runs', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getRunById(tenantContext, runId, options = {}) {
  return unwrap(`/scm/replenishment-runs/${runId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createReplenishmentRun(tenantContext, payload, options = {}) {
  return unwrap('/scm/replenishment-runs', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideRun(tenantContext, runId, payload, options = {}) {
  return unwrap(`/scm/replenishment-runs/${runId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getRunExportUrl(runId) {
  return `${resolveApiBaseUrl()}/scm/replenishment-runs/${runId}/export`;
}

export function convertRecommendation(tenantContext, recommendationId, payload = {}, options = {}) {
  return unwrap(`/scm/recommendations/${recommendationId}/convert`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSupplierScorecards(tenantContext, query = {}, options = {}) {
  return unwrap('/scm/supplier-scorecards', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function evaluateSupplierScorecard(tenantContext, payload, options = {}) {
  return unwrap('/scm/supplier-scorecards/evaluate', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listSupplyRisks(tenantContext, query = {}, options = {}) {
  return unwrap('/scm/risks', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createSupplyRisk(tenantContext, payload, options = {}) {
  return unwrap('/scm/risks', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function updateSupplyRisk(tenantContext, riskId, payload, options = {}) {
  return unwrap(`/scm/risks/${riskId}`, {
    method: 'PATCH',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function scanSupplyRisks(tenantContext, payload, options = {}) {
  return unwrap('/scm/risks/scan', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/scm/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
