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
  return unwrap('/logistics/overview', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listCarriers(tenantContext, query = {}, options = {}) {
  return unwrap('/logistics/carriers', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createCarrier(tenantContext, payload, options = {}) {
  return unwrap('/logistics/carriers', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listRoutes(tenantContext, query = {}, options = {}) {
  return unwrap('/logistics/routes', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createRoute(tenantContext, payload, options = {}) {
  return unwrap('/logistics/routes', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listShipments(tenantContext, query = {}, options = {}) {
  return unwrap('/logistics/shipments', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getShipmentById(tenantContext, shipmentId, options = {}) {
  return unwrap(`/logistics/shipments/${shipmentId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createShipment(tenantContext, payload, options = {}) {
  return unwrap('/logistics/shipments', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function pickPackShipment(tenantContext, shipmentId, payload, options = {}) {
  return unwrap(`/logistics/shipments/${shipmentId}/pick-pack`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function dispatchShipment(tenantContext, shipmentId, payload = {}, options = {}) {
  return unwrap(`/logistics/shipments/${shipmentId}/dispatch`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function retryCarrierDispatch(tenantContext, shipmentId, payload = {}, options = {}) {
  return unwrap(`/logistics/shipments/${shipmentId}/carrier-retry`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function addTrackingEvent(tenantContext, shipmentId, payload, options = {}) {
  return unwrap(`/logistics/shipments/${shipmentId}/tracking-events`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function recordProofOfDelivery(tenantContext, shipmentId, payload, options = {}) {
  return unwrap(`/logistics/shipments/${shipmentId}/pod`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function handoffFailedDeliveryToReturn(tenantContext, shipmentId, payload, options = {}) {
  return unwrap(`/logistics/shipments/${shipmentId}/handoff-return`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function cancelShipment(tenantContext, shipmentId, payload, options = {}) {
  return unwrap(`/logistics/shipments/${shipmentId}/cancel`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getShipmentsExportUrl() {
  return `${resolveApiBaseUrl()}/logistics/shipments/export`;
}

export function listAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/logistics/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
