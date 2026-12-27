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

export function listBomHeaders(tenantContext, query = {}, options = {}) {
  return unwrap('/bom/headers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getBomHeaderById(tenantContext, headerId, options = {}) {
  return unwrap(`/bom/headers/${headerId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBomHeader(tenantContext, payload, options = {}) {
  return unwrap('/bom/headers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createBomRevision(tenantContext, headerId, payload, options = {}) {
  return unwrap(`/bom/headers/${headerId}/revisions`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function submitBomRevision(tenantContext, revisionId, payload = {}, options = {}) {
  return unwrap(`/bom/revisions/${revisionId}/submit`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decideBomRevision(tenantContext, revisionId, payload, options = {}) {
  return unwrap(`/bom/revisions/${revisionId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function explodeBomRevision(tenantContext, revisionId, payload = {}, options = {}) {
  return unwrap(`/bom/revisions/${revisionId}/explode`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getBomExportUrl(revisionId, query = {}) {
  const base = resolveApiBaseUrl();
  const qs = new URLSearchParams(query).toString();
  return `${base}/bom/revisions/${revisionId}/export${qs ? `?${qs}` : ''}`;
}

export function listBomAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/bom/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
