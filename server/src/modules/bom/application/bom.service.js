'use strict';

const { PERMISSIONS, formatMoney, toDecimal } = require('@platform/shared');
const { stringify } = require('csv-stringify/sync');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeBom,
  emitBomAudit,
  runWithBomIdempotency
} = require('./bomSupport');

async function validateAndPrepareBomLines(
  client,
  orgId,
  parentProductId,
  rawLines,
  { excludeRevisionId = null } = {}
) {
  const conversions = await repo.listUomConversions(client, orgId);
  const preparedLines = [];
  let estTotalCostDec = toDecimal('0');

  for (let i = 0; i < rawLines.length; i += 1) {
    const input = rawLines[i];
    const comp = await repo.findProductById(client, orgId, input.componentProductId);
    if (!comp || comp.status !== 'ACTIVE') {
      throw new NotFoundError(
        `Component product ${input.componentProductId} was not found or is inactive.`
      );
    }
    const lineUomId = input.uomId || comp.default_uom_id;
    const uom = await repo.findUomById(client, orgId, lineUomId);
    if (!uom || uom.status !== 'ACTIVE') {
      throw new BusinessRuleError(`Component UOM ${lineUomId} was not found or is inactive.`);
    }

    const uomFactor = domain.resolveBomUomFactor({
      enteredUomId: lineUomId,
      productBaseUomId: comp.default_uom_id,
      conversions
    });

    const scrapMult = toDecimal('1').plus(toDecimal(input.scrapFactorPct || 0).div(100));
    const effBaseQty = toDecimal(input.quantity).times(uomFactor).times(scrapMult);
    estTotalCostDec = estTotalCostDec.plus(effBaseQty.times(toDecimal(comp.standard_cost || '0')));

    const subs = [];
    for (const subIn of input.substitutes || []) {
      const subProd = await repo.findProductById(client, orgId, subIn.substituteProductId);
      if (!subProd || subProd.status !== 'ACTIVE') {
        throw new NotFoundError(
          `Substitute product ${subIn.substituteProductId} was not found or is inactive.`
        );
      }
      if (subProd.id === comp.id) {
        throw new BusinessRuleError(
          `Substitute product "${subProd.sku}" cannot be the same as component "${comp.sku}".`
        );
      }
      const subUomId = subIn.uomId || subProd.default_uom_id;
      const subUom = await repo.findUomById(client, orgId, subUomId);
      if (!subUom || subUom.status !== 'ACTIVE') {
        throw new BusinessRuleError(`Substitute UOM ${subUomId} is invalid or inactive.`);
      }
      domain.resolveBomUomFactor({
        enteredUomId: subUomId,
        productBaseUomId: subProd.default_uom_id,
        conversions
      });

      subs.push({
        substituteProductId: subProd.id,
        uomId: subUomId,
        conversionRatio: subIn.conversionRatio || '1.000000',
        priorityRank: subIn.priorityRank || 1,
        notes: subIn.notes || null
      });
    }

    preparedLines.push({
      lineNumber: input.lineNumber || i + 1,
      componentProductId: comp.id,
      uomId: lineUomId,
      quantity: input.quantity,
      scrapFactorPct: input.scrapFactorPct ?? 0,
      roundingMode: input.roundingMode || 'ROUND_4',
      isPhantom: Boolean(input.isPhantom),
      operationSeq: input.operationSeq || null,
      notes: input.notes || null,
      substitutes: subs
    });
  }

  const edges = await repo.listBomDependencyEdges(client, orgId, { excludeRevisionId });
  domain.assertNoBomCycles({
    rootProductId: parentProductId,
    lines: preparedLines,
    childEdgesByProduct: edges
  });

  return { preparedLines, estTotalCostDec };
}

function collectProductIdsFromExplosionGraph(header, revision, subBomByProductId) {
  const ids = new Set([header.productId]);
  const visited = new Set();

  function collect(rev) {
    if (!rev || visited.has(rev.id)) return;
    visited.add(rev.id);
    for (const l of rev.lines || []) {
      ids.add(l.componentProductId);
      for (const s of l.substitutes || []) {
        ids.add(s.substituteProductId);
      }
      const sub = subBomByProductId.get(l.componentProductId);
      if (sub?.revision) collect(sub.revision);
    }
  }
  collect(revision);
  return [...ids];
}

async function explodeRevisionInTx(
  client,
  tenantContext,
  {
    revisionId = null,
    bomHeaderId = null,
    targetQuantity = '1.0000',
    effectiveDate = new Date().toISOString().slice(0, 10),
    locationId = null,
    allowDraft = false
  }
) {
  const orgId = tenantContext.organizationId;
  let targetHeader = null;
  let targetRevision = null;

  if (revisionId) {
    const found = await repo.findBomRevisionById(client, orgId, revisionId);
    if (!found) throw new NotFoundError('BOM revision not found.');
    targetHeader = found.header;
    targetRevision = found.revision;
  } else if (bomHeaderId) {
    const header = await repo.findBomHeaderById(client, orgId, bomHeaderId);
    if (!header) throw new NotFoundError('BOM header not found.');
    const rev =
      header.activeRevision ||
      header.revisions.find(
        (r) =>
          r.status === 'ACTIVE' &&
          r.effectiveFrom <= effectiveDate &&
          (!r.effectiveTo || r.effectiveTo >= effectiveDate)
      );
    if (!rev) {
      throw new BusinessRuleError(
        `No active BOM revision on "${header.bomCode}" effective on ${effectiveDate}.`
      );
    }
    targetHeader = header;
    targetRevision = rev;
  } else {
    throw new BusinessRuleError('Either bomRevisionId or bomHeaderId is required.');
  }

  const subBomByProductId = await repo.findEffectiveActiveBomsMap(client, orgId, effectiveDate);
  subBomByProductId.delete(targetHeader.productId);

  const productIds = collectProductIdsFromExplosionGraph(
    targetHeader,
    targetRevision,
    subBomByProductId
  );
  const productMetaById = await repo.findProductsByIds(client, orgId, productIds);
  const balancesByProduct = await repo.findBalancesByProductIds(client, orgId, productIds, {
    locationId
  });
  const uomConversions = await repo.listUomConversions(client, orgId);

  return domain.explodeBomStructure({
    rootHeader: targetHeader,
    rootRevision: targetRevision,
    targetQuantity,
    effectiveDate,
    subBomByProductId,
    productMetaById,
    balancesByProduct,
    uomConversions,
    allowDraft
  });
}

async function listBomHeaders({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBomHeaders(client, tenantContext.organizationId, filters)
  );
}

async function getBomHeaderById({ pool, tenantContext, tenantCache = null, headerId }) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const header = await repo.findBomHeaderById(client, tenantContext.organizationId, headerId);
    if (!header) throw new NotFoundError('BOM header not found.');
    return header;
  });
}

async function createBomHeader({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const executeCreate = async () => {
      const parentProd = await repo.findProductById(client, orgId, payload.productId);
      if (!parentProd || parentProd.status !== 'ACTIVE') {
        throw new NotFoundError('Active parent product not found.');
      }
      const headerUomId = payload.uomId || parentProd.default_uom_id;
      const uom = await repo.findUomById(client, orgId, headerUomId);
      if (!uom || uom.status !== 'ACTIVE') {
        throw new BusinessRuleError(`Header UOM ${headerUomId} is invalid or inactive.`);
      }
      const conversions = await repo.listUomConversions(client, orgId);
      domain.resolveBomUomFactor({
        enteredUomId: headerUomId,
        productBaseUomId: parentProd.default_uom_id,
        conversions
      });

      if (payload.routingId) {
        const routing = await repo.findRoutingById(client, orgId, payload.routingId);
        if (!routing || routing.product_id !== parentProd.id) {
          throw new BusinessRuleError('Selected routing does not belong to target product.');
        }
      }

      const { preparedLines, estTotalCostDec } = await validateAndPrepareBomLines(
        client,
        orgId,
        parentProd.id,
        payload.lines
      );

      const bomCode =
        payload.bomCode || (await repo.allocateBomSequence(client, orgId, 'BOM_HEADER', 'BOM'));
      const headerId = await repo.insertBomHeader(client, orgId, {
        ...payload,
        bomCode,
        uomId: headerUomId,
        createdBy: tenantContext.userId || null
      });

      const baseQtyDec = toDecimal(payload.baseQuantity || '1');
      const yieldDiv = toDecimal(payload.yieldPct || 100).div(100);
      const unitCost = formatMoney(estTotalCostDec.div(baseQtyDec).div(yieldDiv));

      const revId = await repo.insertBomRevision(client, orgId, headerId, {
        revisionCode: payload.revisionCode || 'REV-01',
        revisionNumber: 1,
        effectiveFrom: payload.effectiveFrom || new Date().toISOString().slice(0, 10),
        effectiveTo: payload.effectiveTo || null,
        status: payload.submitImmediately ? 'PENDING_APPROVAL' : 'DRAFT',
        yieldPct: payload.yieldPct ?? 100,
        estimatedUnitCost: unitCost,
        changeNotes: payload.changeNotes || 'Initial engineering BOM revision',
        createdBy: tenantContext.userId || null
      });

      await repo.replaceRevisionLines(client, orgId, revId, preparedLines);
      const created = await repo.findBomHeaderById(client, orgId, headerId);

      await emitBomAudit(client, tenantContext, {
        action: 'BOM_HEADER_CREATED',
        entityType: 'bom_header',
        auditEntityType: 'BOM_HEADER',
        entityId: created.id,
        documentNumber: created.bomCode,
        summary: `Created BOM ${created.bomCode} (${parentProd.sku}) with ${preparedLines.length} line(s)`,
        outboxEventType: 'bom.header.created',
        outboxPayload: { bomHeaderId: created.id, bomCode: created.bomCode },
        context
      });
      return created;
    };

    if (payload.idempotencyKey) {
      const res = await runWithBomIdempotency(client, tenantContext, {
        operationScope: 'BOM_HEADER_CREATE',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: payload,
        responseStatus: 201,
        execute: executeCreate
      });
      return res.data;
    }
    return executeCreate();
  });
}

async function createBomRevision({
  pool,
  tenantContext,
  tenantCache = null,
  headerId,
  payload,
  context = {}
}) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const header = await repo.findBomHeaderById(client, orgId, headerId, { forUpdate: true });
    if (!header) throw new NotFoundError('BOM header not found.');

    const { preparedLines, estTotalCostDec } = await validateAndPrepareBomLines(
      client,
      orgId,
      header.productId,
      payload.lines
    );

    const nextNum = await repo.getNextRevisionNumber(client, orgId, header.id);
    const revCode = payload.revisionCode || `REV-${String(nextNum).padStart(2, '0')}`;
    const baseQtyDec = toDecimal(header.baseQuantity || '1');
    const yieldDiv = toDecimal(payload.yieldPct || 100).div(100);
    const unitCost = formatMoney(estTotalCostDec.div(baseQtyDec).div(yieldDiv));

    const revId = await repo.insertBomRevision(client, orgId, header.id, {
      revisionCode: revCode,
      revisionNumber: nextNum,
      effectiveFrom: payload.effectiveFrom || new Date().toISOString().slice(0, 10),
      effectiveTo: payload.effectiveTo || null,
      status: payload.submitImmediately ? 'PENDING_APPROVAL' : 'DRAFT',
      yieldPct: payload.yieldPct ?? 100,
      estimatedUnitCost: unitCost,
      changeNotes: payload.changeNotes || null,
      createdBy: tenantContext.userId || null
    });
    await repo.replaceRevisionLines(client, orgId, revId, preparedLines);

    const fresh = await repo.findBomHeaderById(client, orgId, header.id);
    await emitBomAudit(client, tenantContext, {
      action: 'BOM_REVISION_CREATED',
      entityType: 'bom_revision',
      auditEntityType: 'BOM_REVISION',
      entityId: revId,
      documentNumber: `${header.bomCode}/${revCode}`,
      summary: `Created BOM revision ${header.bomCode}/${revCode} (${preparedLines.length} lines)`,
      context
    });
    return fresh;
  });
}

async function submitBomRevision({
  pool,
  tenantContext,
  tenantCache = null,
  revisionId,
  payload = {},
  context = {}
}) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const found = await repo.findBomRevisionById(client, orgId, revisionId, { forUpdate: true });
    if (!found) throw new NotFoundError('BOM revision not found.');
    const { header, revision } = found;
    assertVersion(revision.version, payload.expectedVersion, 'BOM revision');
    domain.assertValidBomRevisionTransition(revision.status, 'PENDING_APPROVAL');

    await repo.updateBomRevisionFields(client, orgId, revision.id, {
      status: 'PENDING_APPROVAL',
      submittedBy: tenantContext.userId || null,
      submittedAt: new Date().toISOString(),
      updatedBy: tenantContext.userId || null
    });

    const refreshed = await repo.findBomRevisionById(client, orgId, revision.id);
    await emitBomAudit(client, tenantContext, {
      action: 'BOM_REVISION_SUBMITTED',
      entityType: 'bom_revision',
      auditEntityType: 'BOM_REVISION',
      entityId: revision.id,
      documentNumber: `${header.bomCode}/${revision.revisionCode}`,
      summary: `Submitted BOM revision ${header.bomCode}/${revision.revisionCode} for approval`,
      context
    });
    return refreshed.revision;
  });
}

async function decideBomRevision({
  pool,
  tenantContext,
  tenantCache = null,
  revisionId,
  payload,
  context = {}
}) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_APPROVE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const found = await repo.findBomRevisionById(client, orgId, revisionId, { forUpdate: true });
    if (!found) throw new NotFoundError('BOM revision not found.');
    const { header, revision } = found;
    assertVersion(revision.version, payload.expectedVersion, 'BOM revision');

    if (payload.decision === 'REJECT') {
      domain.assertValidBomRevisionTransition(revision.status, 'DRAFT');
      domain.assertRevisionApprovalSoD(revision, tenantContext.userId);
      await repo.updateBomRevisionFields(client, orgId, revision.id, {
        status: 'DRAFT',
        rejectionReason: payload.reason || 'Returned to draft by reviewer',
        updatedBy: tenantContext.userId || null
      });
    } else if (payload.decision === 'OBSOLETE') {
      domain.assertValidBomRevisionTransition(revision.status, 'OBSOLETE');
      await repo.updateBomRevisionFields(client, orgId, revision.id, {
        status: 'OBSOLETE',
        obsoletedBy: tenantContext.userId || null,
        obsoletedAt: new Date().toISOString(),
        updatedBy: tenantContext.userId || null
      });
      if (header.activeRevisionId === revision.id) {
        await repo.setHeaderActiveRevision(
          client,
          orgId,
          header.id,
          null,
          tenantContext.userId || null
        );
      }
    } else {
      domain.assertValidBomRevisionTransition(revision.status, 'ACTIVE');
      domain.assertRevisionApprovalSoD(revision, tenantContext.userId);

      // Re-verify acyclic graph across whole active+draft structure prior to activation
      const edges = await repo.listBomDependencyEdges(client, orgId, {
        excludeRevisionId: revision.id
      });
      domain.assertNoBomCycles({
        rootProductId: header.productId,
        lines: revision.lines,
        childEdgesByProduct: edges
      });

      await repo.supersedeActiveRevisionsForHeader(client, orgId, header.id, {
        exceptRevisionId: revision.id,
        actorUserId: tenantContext.userId || null
      });

      await repo.updateBomRevisionFields(client, orgId, revision.id, {
        status: 'ACTIVE',
        approvedBy: tenantContext.userId || null,
        approvedAt: new Date().toISOString(),
        updatedBy: tenantContext.userId || null
      });
      await repo.setHeaderActiveRevision(
        client,
        orgId,
        header.id,
        revision.id,
        tenantContext.userId || null
      );
    }

    const refreshed = await repo.findBomRevisionById(client, orgId, revision.id);
    await emitBomAudit(client, tenantContext, {
      action: `BOM_REVISION_${payload.decision}`,
      entityType: 'bom_revision',
      auditEntityType: 'BOM_REVISION',
      entityId: revision.id,
      documentNumber: `${header.bomCode}/${revision.revisionCode}`,
      summary: `${payload.decision} executed on ${header.bomCode}/${revision.revisionCode}`,
      outboxEventType:
        payload.decision === 'APPROVE_AND_ACTIVATE' ? 'bom.revision.activated' : null,
      outboxPayload: {
        bomHeaderId: header.id,
        bomRevisionId: revision.id,
        productId: header.productId
      },
      context
    });
    return refreshed.revision;
  });
}

async function explodeBomRevision({
  pool,
  tenantContext,
  tenantCache = null,
  revisionId,
  payload = {},
  context = {}
}) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_EXPLODE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const result = await explodeRevisionInTx(client, tenantContext, {
      revisionId,
      targetQuantity: payload.quantity || '1.0000',
      effectiveDate: payload.effectiveDate || new Date().toISOString().slice(0, 10),
      locationId: payload.locationId || null
    });

    await emitBomAudit(client, tenantContext, {
      action: 'BOM_REVISION_EXPLODED',
      entityType: 'bom_revision',
      auditEntityType: 'EXPLOSION',
      entityId: result.bomRevisionId,
      documentNumber: `${result.bomCode}/${result.revisionCode}`,
      summary: `Exploded ${result.bomCode}/${result.revisionCode} x ${result.targetQuantity} (PKR ${result.estimatedTotalCost})`,
      context
    });

    return result;
  });
}

async function exportBomRevisionCsv({
  pool,
  tenantContext,
  tenantCache = null,
  revisionId,
  query = {},
  context = {}
}) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_EXPORT
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const exp = await explodeRevisionInTx(client, tenantContext, {
      revisionId,
      targetQuantity: query.quantity || '1.0000',
      effectiveDate: query.effectiveDate || new Date().toISOString().slice(0, 10),
      locationId: query.locationId || null,
      allowDraft: true
    });

    const csv = stringify(
      exp.consolidatedComponents.map((c) => ({
        bom_code: exp.bomCode,
        revision: exp.revisionCode,
        product_sku: exp.productSku || exp.productId,
        component_sku: c.componentSku || c.componentProductId,
        component_name: c.componentName || '',
        uom: c.uomCode || '',
        required_qty: c.requiredQty,
        available_qty: c.availableQty,
        shortage_qty: c.shortageQty,
        unit_cost_pkr: c.unitCost,
        total_cost_pkr: c.estimatedTotalCost
      })),
      { header: true }
    );

    await emitBomAudit(client, tenantContext, {
      action: 'BOM_STRUCTURE_EXPORTED',
      entityType: 'bom_revision',
      auditEntityType: 'EXPORT',
      entityId: exp.bomRevisionId,
      documentNumber: `${exp.bomCode}/${exp.revisionCode}`,
      summary: `Exported CSV costed BOM for ${exp.bomCode}/${exp.revisionCode}`,
      context
    });

    return {
      filename: `${exp.bomCode}-${exp.revisionCode}-bom.csv`,
      csv
    };
  });
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeBom({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.BOM_BOM_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAuditEvents(client, tenantContext.organizationId, filters)
  );
}

module.exports = {
  listBomHeaders,
  getBomHeaderById,
  createBomHeader,
  createBomRevision,
  submitBomRevision,
  decideBomRevision,
  explodeBomRevision,
  explodeRevisionInTx,
  exportBomRevisionCsv,
  listAuditEvents
};
