'use strict';

function ensurePool(pool, request) {
  return pool || request.serverDbPool || null;
}

function requestMeta(request) {
  return {
    ip: request.ip || null,
    userAgent: request.headers['user-agent'] || null
  };
}

function extractIdempotencyKey(request) {
  const hdr = request.headers['idempotency-key'] || request.headers['x-idempotency-key'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
  return request.body?.idempotencyKey || null;
}

function extractExpectedVersion(request) {
  if (request.body && request.body.expectedVersion !== undefined) {
    return request.body.expectedVersion;
  }
  const ifMatch = request.headers['if-match'];
  if (typeof ifMatch === 'string' && ifMatch.trim()) {
    const cleaned = ifMatch.replace(/W\//i, '').replace(/"/g, '').trim();
    const num = Number(cleaned);
    if (Number.isInteger(num) && num >= 1) return num;
  }
  return undefined;
}

function formatEtag(version) {
  return `W/"${Number(version || 1)}"`;
}

module.exports = {
  ensurePool,
  requestMeta,
  extractIdempotencyKey,
  extractExpectedVersion,
  formatEtag
};
