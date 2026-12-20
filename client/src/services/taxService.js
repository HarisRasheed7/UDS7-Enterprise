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

export function listJurisdictions(tenantContext, query = {}, options = {}) {
  return unwrap('/tax/jurisdictions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createJurisdiction(tenantContext, payload, options = {}) {
  return unwrap('/tax/jurisdictions', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTaxCodes(tenantContext, query = {}, options = {}) {
  return unwrap('/tax/codes', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createTaxCode(tenantContext, payload, options = {}) {
  return unwrap('/tax/codes', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function addTaxRateVersion(tenantContext, taxCodeId, payload, options = {}) {
  return unwrap(`/tax/codes/${taxCodeId}/rates`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTaxGroups(tenantContext, query = {}, options = {}) {
  return unwrap('/tax/groups', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createTaxGroup(tenantContext, payload, options = {}) {
  return unwrap('/tax/groups', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listExemptions(tenantContext, query = {}, options = {}) {
  return unwrap('/tax/exemptions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createExemption(tenantContext, payload, options = {}) {
  return unwrap('/tax/exemptions', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideExemption(tenantContext, exemptionId, payload, options = {}) {
  return unwrap(`/tax/exemptions/${exemptionId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function calculateTax(tenantContext, payload, options = {}) {
  return unwrap('/tax/calculate', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTaxTransactions(tenantContext, query = {}, options = {}) {
  return unwrap('/tax/transactions', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function postTaxTransaction(tenantContext, taxTransactionId, payload, options = {}) {
  return unwrap(`/tax/transactions/${taxTransactionId}/post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseTaxTransaction(tenantContext, taxTransactionId, payload, options = {}) {
  return unwrap(`/tax/transactions/${taxTransactionId}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getTaxSummaryReport(tenantContext, query = {}, options = {}) {
  return unwrap('/tax/reports/summary', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listTaxAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/tax/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
