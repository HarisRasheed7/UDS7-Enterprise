'use strict';

const { formatMoney, formatQuantity, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ConflictError, ForbiddenError } = require('../../../utils/errors');

function assertValidBomRevisionTransition(currentStatus, targetStatus) {
  const allowed = {
    DRAFT: ['PENDING_APPROVAL', 'ACTIVE', 'OBSOLETE'],
    PENDING_APPROVAL: ['ACTIVE', 'DRAFT', 'OBSOLETE'],
    ACTIVE: ['OBSOLETE'],
    OBSOLETE: []
  };
  const validTargets = allowed[currentStatus] || [];
  if (!validTargets.includes(targetStatus)) {
    throw new BusinessRuleError(
      `Invalid BOM revision transition from ${currentStatus} to ${targetStatus}.`
    );
  }
}

function assertRevisionApprovalSoD(revision, actorUserId) {
  if (!actorUserId) return;
  if (revision.createdBy && revision.createdBy === actorUserId) {
    throw new ForbiddenError(
      `Maker-Checker SoD violation: creator of revision "${revision.revisionCode}" cannot self-approve or activate it.`
    );
  }
}

function assertVersionMatch(currentVersion, expectedVersion, entityName = 'BOM record') {
  if (expectedVersion !== undefined && expectedVersion !== null) {
    if (Number(expectedVersion) !== Number(currentVersion)) {
      throw new ConflictError(
        `Stale version for ${entityName}: expected ${expectedVersion}, current ${currentVersion}.`
      );
    }
  }
}

function assertRevisionEffectiveForDate(
  revision,
  effectiveDate = new Date().toISOString().slice(0, 10),
  { allowObsolete = false, allowDraft = false } = {}
) {
  if (!revision) {
    throw new BusinessRuleError('BOM revision was not found.');
  }
  if (revision.status === 'OBSOLETE' && !allowObsolete) {
    throw new BusinessRuleError(
      `BOM revision "${revision.revisionCode}" is OBSOLETE and cannot be used for explosion or production.`
    );
  }
  if ((revision.status === 'DRAFT' || revision.status === 'PENDING_APPROVAL') && !allowDraft) {
    throw new BusinessRuleError(
      `BOM revision "${revision.revisionCode}" is ${revision.status} and has not been activated yet.`
    );
  }
  if (revision.effectiveFrom && effectiveDate < String(revision.effectiveFrom).slice(0, 10)) {
    throw new BusinessRuleError(
      `BOM revision "${revision.revisionCode}" is not effective until ${String(revision.effectiveFrom).slice(0, 10)} (requested ${effectiveDate}).`
    );
  }
  if (revision.effectiveTo && effectiveDate > String(revision.effectiveTo).slice(0, 10)) {
    throw new BusinessRuleError(
      `BOM revision "${revision.revisionCode}" expired after ${String(revision.effectiveTo).slice(0, 10)} (requested ${effectiveDate}).`
    );
  }
}

function resolveBomUomFactor({ enteredUomId, productBaseUomId, conversions = [] }) {
  const fromId = enteredUomId || productBaseUomId;
  if (fromId === productBaseUomId) {
    return toDecimal('1');
  }
  const direct = conversions.find(
    (c) =>
      c.status === 'ACTIVE' &&
      (c.from_uom_id || c.fromUomId) === fromId &&
      (c.to_uom_id || c.toUomId) === productBaseUomId
  );
  if (direct) {
    return toDecimal(direct.conversion_factor || direct.conversionFactor);
  }
  const inverse = conversions.find(
    (c) =>
      c.status === 'ACTIVE' &&
      (c.from_uom_id || c.fromUomId) === productBaseUomId &&
      (c.to_uom_id || c.toUomId) === fromId
  );
  if (inverse) {
    const invDec = toDecimal(inverse.conversion_factor || inverse.conversionFactor);
    if (invDec.gt(0)) {
      return toDecimal('1').div(invDec);
    }
  }
  throw new BusinessRuleError(
    `Incompatible unit of measure: no active conversion path found between UOM "${fromId}" and component base UOM "${productBaseUomId}".`
  );
}

/**
 * Traverses component & substitute directed edges cleanly using DFS to block direct or
 * transitive circular Bill of Materials structures before persistence or explosion.
 */
function assertNoBomCycles({ rootProductId, lines = [], childEdgesByProduct = new Map() }) {
  const visited = new Set();
  const stack = new Set([rootProductId]);

  const directTargets = [];
  for (const l of lines) {
    if (l.componentProductId) directTargets.push(l.componentProductId);
    for (const sub of l.substitutes || []) {
      if (sub.substituteProductId) directTargets.push(sub.substituteProductId);
    }
  }

  function dfs(nodeId, trail) {
    if (stack.has(nodeId)) {
      throw new BusinessRuleError(
        `Circular BOM structure detected: ${[...trail, nodeId].join(' -> ')}.`
      );
    }
    if (visited.has(nodeId)) return;

    stack.add(nodeId);
    const nextEdges = childEdgesByProduct.get(nodeId) || [];
    for (const childId of nextEdges) {
      dfs(childId, [...trail, nodeId]);
    }
    stack.delete(nodeId);
    visited.add(nodeId);
  }

  for (const targetId of directTargets) {
    dfs(targetId, [rootProductId]);
  }
}

function serializeBomSubstitute(row) {
  return {
    id: row.id,
    bomLineId: row.bom_line_id,
    substituteProductId: row.substitute_product_id,
    substituteSku: row.substitute_sku || null,
    substituteName: row.substitute_name || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    conversionRatio: String(row.conversion_ratio || '1.000000'),
    priorityRank: Number(row.priority_rank || 1),
    notes: row.notes || null
  };
}

function serializeBomLine(row, substitutes = []) {
  return {
    id: row.id,
    bomRevisionId: row.bom_revision_id,
    lineNumber: Number(row.line_number),
    componentProductId: row.component_product_id,
    componentSku: row.component_sku || null,
    componentName: row.component_name || null,
    componentStandardCost:
      row.component_standard_cost !== undefined
        ? formatMoney(row.component_standard_cost)
        : undefined,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    quantity: formatQuantity(row.quantity),
    scrapFactorPct: String(row.scrap_factor_pct || '0.0000'),
    roundingMode: row.rounding_mode || 'ROUND_4',
    isPhantom: Boolean(row.is_phantom),
    operationSeq:
      row.operation_seq !== null && row.operation_seq !== undefined
        ? Number(row.operation_seq)
        : null,
    notes: row.notes || null,
    substitutes: substitutes.map(serializeBomSubstitute)
  };
}

function formatDateColumn(val) {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function serializeBomRevision(row, lines = []) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    bomHeaderId: row.bom_header_id,
    revisionCode: row.revision_code,
    revisionNumber: Number(row.revision_number),
    effectiveFrom: formatDateColumn(row.effective_from),
    effectiveTo: formatDateColumn(row.effective_to),
    status: row.status,
    yieldPct: String(row.yield_pct || '100.0000'),
    estimatedUnitCost: formatMoney(row.estimated_unit_cost || '0'),
    changeNotes: row.change_notes || null,
    rejectionReason: row.rejection_reason || null,
    createdBy: row.created_by || null,
    submittedBy: row.submitted_by || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    obsoletedBy: row.obsoleted_by || null,
    obsoletedAt: row.obsoleted_at || null,
    version: Number(row.version || 1),
    lines,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeBomHeader(row, { revisions = [], activeRevision = null } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    bomCode: row.bom_code,
    name: row.name,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    bomType: row.bom_type,
    baseQuantity: formatQuantity(row.base_quantity),
    routingId: row.routing_id || null,
    currencyCode: row.currency_code || 'PKR',
    isDefault: Boolean(row.is_default),
    activeRevisionId: row.active_revision_id || null,
    activeRevision,
    revisions,
    status: row.status,
    notes: row.notes || null,
    version: Number(row.version || 1),
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

module.exports = {
  assertValidBomRevisionTransition,
  assertRevisionApprovalSoD,
  assertVersionMatch,
  assertRevisionEffectiveForDate,
  resolveBomUomFactor,
  assertNoBomCycles,
  serializeBomSubstitute,
  serializeBomLine,
  serializeBomRevision,
  serializeBomHeader
};
