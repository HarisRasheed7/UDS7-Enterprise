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

export function listPolicies(tenantContext, query = {}, options = {}) {
  return unwrap('/budgeting/policies', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPolicy(tenantContext, payload, options = {}) {
  return unwrap('/budgeting/policies', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listBudgets(tenantContext, query = {}, options = {}) {
  return unwrap('/budgeting/budgets', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getBudgetById(tenantContext, budgetId, options = {}) {
  return unwrap(`/budgeting/budgets/${budgetId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBudget(tenantContext, payload, options = {}) {
  return unwrap('/budgeting/budgets', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBudgetRevision(tenantContext, budgetId, payload, options = {}) {
  return unwrap(`/budgeting/budgets/${budgetId}/revisions`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function archiveBudget(tenantContext, budgetId, payload = {}, options = {}) {
  return unwrap(`/budgeting/budgets/${budgetId}/archive`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function restoreBudget(tenantContext, budgetId, payload = {}, options = {}) {
  return unwrap(`/budgeting/budgets/${budgetId}/restore`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitVersion(tenantContext, versionId, payload = {}, options = {}) {
  return unwrap(`/budgeting/versions/${versionId}/submit`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideVersion(tenantContext, versionId, payload, options = {}) {
  return unwrap(`/budgeting/versions/${versionId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function activateVersion(tenantContext, versionId, payload = {}, options = {}) {
  return unwrap(`/budgeting/versions/${versionId}/activate`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listConsumptions(tenantContext, query = {}, options = {}) {
  return unwrap('/budgeting/consumptions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function checkOrConsumeBudget(tenantContext, payload, options = {}) {
  return unwrap('/budgeting/check', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getVarianceAnalysis(tenantContext, query = {}, options = {}) {
  return unwrap('/budgeting/variance', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listForecasts(tenantContext, query = {}, options = {}) {
  return unwrap('/budgeting/forecasts', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createForecast(tenantContext, payload, options = {}) {
  return unwrap('/budgeting/forecasts', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/budgeting/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
