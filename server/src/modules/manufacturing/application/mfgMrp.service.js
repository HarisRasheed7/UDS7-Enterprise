'use strict';

const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { purchasingService } = require('../../purchasing');
const { ConflictError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { createProductionOrderInTx } = require('./mfgOrder.service');
const { authorizeMfg, emitMfgAudit, runWithMfgIdempotency } = require('./mfgSupport');

async function listMrpRuns({ pool, tenantContext, tenantCache = null }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MANUFACTURING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listMrpRuns(client, tenantContext.organizationId)
  );
}

async function getMrpRunById({ pool, tenantContext, tenantCache = null, runId }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MANUFACTURING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const run = await repo.findMrpRunById(client, tenantContext.organizationId, runId);
    if (!run) throw new NotFoundError('MRP run not found.');
    return run;
  });
}

async function runMrp({ pool, tenantContext, tenantCache = null, payload = {}, context = {} }) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MRP_RUN,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executeRun = async () => {
      const snapshot = await repo.collectMrpInputSnapshot(client, orgId);
      const plan = domain.computeMrpPlan({
        items: snapshot,
        planningHorizonDays: payload.planningHorizonDays || 30,
        defaultLeadTimeDays: payload.defaultLeadTimeDays ?? 7,
        includeSalesOrders: payload.includeSalesOrders !== false,
        includeSafetyStock: payload.includeSafetyStock !== false
      });

      const runNumber = await repo.allocateMfgSequence(client, orgId, 'MRP_RUN', 'MRP');
      const runRow = await repo.insertMrpRun(client, orgId, {
        companyId: payload.companyId || null,
        branchId: payload.branchId || null,
        runNumber,
        planningHorizonDays: payload.planningHorizonDays || 30,
        horizonEndDate: plan.horizonEndDate,
        includeSalesOrders: payload.includeSalesOrders !== false,
        includeSafetyStock: payload.includeSafetyStock !== false,
        totalItemsEvaluated: plan.totalItemsEvaluated,
        totalShortageItems: plan.totalShortageItems,
        totalSuggestions: plan.totalSuggestions,
        notes: payload.notes || null,
        runBy: tenantContext.userId || null
      });

      for (const s of plan.suggestions) {
        const sugNumber = await repo.allocateMfgSequence(client, orgId, 'MRP_SUGGESTION', 'MPS');
        await repo.insertMrpSuggestion(client, orgId, runRow.id, {
          ...s,
          suggestionNumber: sugNumber
        });
      }

      const full = await repo.findMrpRunById(client, orgId, runRow.id);
      await emitMfgAudit(client, tenantContext, {
        action: 'MFG_MRP_RUN_COMPLETED',
        entityType: 'mfg_mrp_run',
        auditEntityType: 'MRP_RUN',
        entityId: full.id,
        documentNumber: full.runNumber,
        summary: `Executed MRP ${full.runNumber}: evaluated ${full.totalItemsEvaluated} item(s), generated ${full.totalSuggestions} suggestion(s)`,
        outboxEventType: 'mfg.mrp.completed',
        outboxPayload: { mrpRunId: full.id, runNumber: full.runNumber },
        context
      });
      return full;
    };

    if (payload.idempotencyKey) {
      const res = await runWithMfgIdempotency(client, tenantContext, {
        operationScope: 'MFG_MRP_RUN',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: payload,
        responseStatus: 201,
        execute: executeRun
      });
      return res.data;
    }
    return executeRun();
  });
}

async function convertMrpSuggestion({
  pool,
  tenantContext,
  tenantCache = null,
  suggestionId,
  payload,
  context = {}
}) {
  await authorizeMfg({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.MFG_MRP_CONVERT
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const suggestion = await repo.findMrpSuggestionById(client, orgId, suggestionId, {
      forUpdate: true
    });
    if (!suggestion) throw new NotFoundError('MRP suggestion not found.');
    if (suggestion.status !== 'OPEN') {
      throw new ConflictError(
        `MRP suggestion ${suggestion.suggestionNumber} is already ${suggestion.status}.`
      );
    }

    let convertedEntityType;
    let convertedEntityId;
    let convertedDocumentNumber;

    if (suggestion.suggestionType === 'PRODUCTION_SUGGESTION') {
      const materials =
        Array.isArray(payload.materials) && payload.materials.length > 0
          ? payload.materials
          : [
              {
                componentProductId: suggestion.productId,
                uomId: suggestion.uomId,
                plannedQty: suggestion.netRequirementQty
              }
            ];

      const mo = await createProductionOrderInTx(
        client,
        tenantContext,
        {
          productId: suggestion.productId,
          uomId: suggestion.uomId,
          sourceLocationId: payload.sourceLocationId || payload.destinationLocationId,
          destinationLocationId: payload.destinationLocationId,
          plannedQty: suggestion.netRequirementQty,
          plannedEndDate: suggestion.requiredDate,
          currencyCode: suggestion.currencyCode,
          materials,
          notes: `Generated from MRP suggestion ${suggestion.suggestionNumber}`
        },
        { mrpSuggestionId: suggestion.id, context }
      );
      convertedEntityType = 'PRODUCTION_ORDER';
      convertedEntityId = mo.id;
      convertedDocumentNumber = mo.moNumber;
    } else {
      const pr = await purchasingService.createRequisitionInTx(
        client,
        tenantContext,
        {
          destinationLocationId: payload.destinationLocationId,
          preferredSupplierId: payload.preferredSupplierId || null,
          title:
            payload.title ||
            `MRP Replenishment (${suggestion.suggestionNumber}) - ${suggestion.productSku || ''}`.trim(),
          priority: suggestion.suggestionType === 'SHORTAGE_ALERT' ? 'URGENT' : 'NORMAL',
          neededByDate: suggestion.requiredDate,
          currencyCode: suggestion.currencyCode,
          justification: `Generated from MRP suggestion ${suggestion.suggestionNumber}`,
          lines: [
            {
              productId: suggestion.productId,
              uomId: suggestion.uomId,
              requestedQty: suggestion.netRequirementQty,
              estimatedUnitPrice: suggestion.estimatedUnitCost
            }
          ]
        },
        context
      );
      convertedEntityType = 'PURCHASE_REQUISITION';
      convertedEntityId = pr.id;
      convertedDocumentNumber = pr.requisitionNumber;
    }

    const updatedSug = await repo.markMrpSuggestionConverted(client, orgId, suggestion.id, {
      entityType: convertedEntityType,
      entityId: convertedEntityId,
      documentNumber: convertedDocumentNumber,
      convertedBy: tenantContext.userId || null
    });

    await emitMfgAudit(client, tenantContext, {
      action: 'MFG_MRP_SUGGESTION_CONVERTED',
      entityType: 'mfg_mrp_suggestion',
      auditEntityType: 'MRP_SUGGESTION',
      entityId: suggestion.id,
      documentNumber: suggestion.suggestionNumber,
      summary: `Converted ${suggestion.suggestionNumber} -> ${convertedEntityType} ${convertedDocumentNumber}`,
      context
    });

    return updatedSug;
  });
}

module.exports = {
  listMrpRuns,
  getMrpRunById,
  runMrp,
  convertMrpSuggestion
};
