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
  return unwrap('/hr-payroll/control-settings', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function upsertControlSettings(tenantContext, payload, options = {}) {
  return unwrap('/hr-payroll/control-settings', {
    method: 'PUT',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listComponents(tenantContext, options = {}) {
  return unwrap('/hr-payroll/components', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createComponent(tenantContext, payload, options = {}) {
  return unwrap('/hr-payroll/components', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listStructures(tenantContext, options = {}) {
  return unwrap('/hr-payroll/structures', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createStructure(tenantContext, payload, options = {}) {
  return unwrap('/hr-payroll/structures', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listLoans(tenantContext, query = {}, options = {}) {
  return unwrap('/hr-payroll/loans', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createLoan(tenantContext, payload, options = {}) {
  return unwrap('/hr-payroll/loans', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPayPeriods(tenantContext, options = {}) {
  return unwrap('/hr-payroll/pay-periods', {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPayPeriod(tenantContext, payload, options = {}) {
  return unwrap('/hr-payroll/pay-periods', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPayrollRuns(tenantContext, query = {}, options = {}) {
  return unwrap('/hr-payroll/runs', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function getPayrollRunById(tenantContext, runId, options = {}) {
  return unwrap(`/hr-payroll/runs/${runId}`, {
    method: 'GET',
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function createPayrollRun(tenantContext, payload, options = {}) {
  return unwrap('/hr-payroll/runs', {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function recalculatePayrollRun(tenantContext, runId, payload, options = {}) {
  return unwrap(`/hr-payroll/runs/${runId}/recalculate`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function decidePayrollRun(tenantContext, runId, payload, options = {}) {
  return unwrap(`/hr-payroll/runs/${runId}/decide`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function postPayrollRun(tenantContext, runId, payload = {}, options = {}) {
  return unwrap(`/hr-payroll/runs/${runId}/post`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function payPayrollRun(tenantContext, runId, payload = {}, options = {}) {
  return unwrap(`/hr-payroll/runs/${runId}/pay`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function reversePayrollRun(tenantContext, runId, payload, options = {}) {
  return unwrap(`/hr-payroll/runs/${runId}/reverse`, {
    method: 'POST',
    body: payload,
    ...scopeHeaders(tenantContext),
    ...options
  });
}

export function listPayrollAuditEvents(tenantContext, query = {}, options = {}) {
  return unwrap('/hr-payroll/audit-events', {
    method: 'GET',
    query,
    ...scopeHeaders(tenantContext),
    ...options
  });
}
