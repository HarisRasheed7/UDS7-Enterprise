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
  return unwrap('/manufacturing/control-settings', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertControlSettings(tenantContext, payload, options = {}) {
  return unwrap('/manufacturing/control-settings', {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listWorkCenters(tenantContext, options = {}) {
  return unwrap('/manufacturing/work-centers', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createWorkCenter(tenantContext, payload, options = {}) {
  return unwrap('/manufacturing/work-centers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listRoutings(tenantContext, query = {}, options = {}) {
  return unwrap('/manufacturing/routings', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createRouting(tenantContext, payload, options = {}) {
  return unwrap('/manufacturing/routings', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listProductionOrders(tenantContext, query = {}, options = {}) {
  return unwrap('/manufacturing/orders', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getProductionOrderById(tenantContext, orderId, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createProductionOrder(tenantContext, payload, options = {}) {
  return unwrap('/manufacturing/orders', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitProductionOrder(tenantContext, orderId, payload = {}, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}/submit`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideProductionOrder(tenantContext, orderId, payload, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function substituteMaterialLine(tenantContext, orderId, lineId, payload, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}/materials/${lineId}/substitute`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function issueMaterials(tenantContext, orderId, payload, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}/issue-materials`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function completeOperation(tenantContext, orderId, opId, payload, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}/operations/${opId}/complete`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createReworkRequest(tenantContext, orderId, payload, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}/rework`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function recordProductionOutput(tenantContext, orderId, payload, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}/record-output`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function cancelProductionOrder(tenantContext, orderId, payload, options = {}) {
  return unwrap(`/manufacturing/orders/${orderId}/cancel`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listMrpRuns(tenantContext, options = {}) {
  return unwrap('/manufacturing/mrp/runs', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getMrpRunById(tenantContext, runId, options = {}) {
  return unwrap(`/manufacturing/mrp/runs/${runId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function runMrp(tenantContext, payload = {}, options = {}) {
  return unwrap('/manufacturing/mrp/runs', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function convertMrpSuggestion(tenantContext, suggestionId, payload, options = {}) {
  return unwrap(`/manufacturing/mrp/suggestions/${suggestionId}/convert`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listMfgAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/manufacturing/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
