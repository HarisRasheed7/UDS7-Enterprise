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

export function getControlSettings(tenantContext, options = {}) {
  return unwrap('/expenses/settings', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertControlSettings(tenantContext, payload, options = {}) {
  return unwrap('/expenses/settings', {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listCostCenters(tenantContext, query = {}, options = {}) {
  return unwrap('/expenses/cost-centers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createCostCenter(tenantContext, payload, options = {}) {
  return unwrap('/expenses/cost-centers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listCategories(tenantContext, query = {}, options = {}) {
  return unwrap('/expenses/categories', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createCategory(tenantContext, payload, options = {}) {
  return unwrap('/expenses/categories', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listClaims(tenantContext, query = {}, options = {}) {
  return unwrap('/expenses/claims', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createClaim(tenantContext, payload, options = {}) {
  return unwrap('/expenses/claims', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideClaim(tenantContext, claimId, payload, options = {}) {
  return unwrap(`/expenses/claims/${claimId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function recallClaim(tenantContext, claimId, payload, options = {}) {
  return unwrap(`/expenses/claims/${claimId}/recall`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function postClaim(tenantContext, claimId, payload = {}, options = {}) {
  return unwrap(`/expenses/claims/${claimId}/post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseClaim(tenantContext, claimId, payload, options = {}) {
  return unwrap(`/expenses/claims/${claimId}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listAdvances(tenantContext, query = {}, options = {}) {
  return unwrap('/expenses/advances', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createAdvance(tenantContext, payload, options = {}) {
  return unwrap('/expenses/advances', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listReimbursements(tenantContext, query = {}, options = {}) {
  return unwrap('/expenses/reimbursements', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createReimbursement(tenantContext, payload, options = {}) {
  return unwrap('/expenses/reimbursements', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reverseReimbursement(tenantContext, reimbursementId, payload, options = {}) {
  return unwrap(`/expenses/reimbursements/${reimbursementId}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reconcileExpensesToGl(tenantContext, query = {}, options = {}) {
  return unwrap('/expenses/reconcile', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/expenses/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
