'use strict';

const Decimal = require('decimal.js');
const { stringify } = require('csv-stringify/sync');
const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const { purchasingService } = require('../../purchasing');
const { warehouseService } = require('../../warehouse');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeScm,
  emitScmAudit,
  runWithScmIdempotency
} = require('./scmSupport');

async function getOverview({ pool, tenantContext, tenantCache = null }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const metrics = await repo.getDashboardMetrics(client, orgId);
    const recentRuns = await repo.listRuns(client, orgId, { limit: 10 });
    const scorecards = await repo.listSupplierScorecards(client, orgId, { limit: 10 });
    const openRisks = await repo.listSupplyRisks(client, orgId, { status: 'OPEN', limit: 10 });
    return {
      metrics,
      recentRuns,
      scorecards,
      openRisks
    };
  });
}

async function listPolicies({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPolicies(client, tenantContext.organizationId, filters)
  );
}

async function createPolicy({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_POLICY_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await runWithScmIdempotency(client, tenantContext, {
      operationScope: 'POLICY_CREATE',
      idempotencyKey,
      requestPayload: payload,
      responseStatus: 201,
      execute: async () => {
        const orgId = tenantContext.organizationId;
        const company = await repo.findCompanyById(client, orgId, payload.companyId);
        if (!company) throw new NotFoundError('Company was not found.');
        const product = await repo.findProductById(client, orgId, payload.productId);
        if (!product) throw new NotFoundError('Product was not found.');
        const uom = await repo.findUomById(client, orgId, payload.uomId);
        if (!uom) throw new NotFoundError('UOM was not found.');
        const location = await repo.findLocationById(client, orgId, payload.locationId);
        if (!location) throw new NotFoundError('Location was not found.');
        if (payload.warehouseId) {
          const wh = await repo.findWarehouseById(client, orgId, payload.warehouseId);
          if (!wh) throw new NotFoundError('Destination warehouse was not found.');
        }
        if (payload.sourceWarehouseId) {
          const srcWh = await repo.findWarehouseById(client, orgId, payload.sourceWarehouseId);
          if (!srcWh) throw new NotFoundError('Source warehouse was not found.');
        }
        if (payload.preferredSupplierId) {
          const sup = await repo.findSupplierById(client, orgId, payload.preferredSupplierId);
          if (!sup) throw new NotFoundError('Preferred supplier was not found.');
        }

        const policyCode =
          payload.policyCode || (await repo.allocateScmSequence(client, orgId, 'SCM_POL', 'SCP'));
        const unitCostPkr =
          Number(payload.unitCostPkr || 0) > 0
            ? payload.unitCostPkr
            : String(product.standard_cost || '0.0000');

        const created = await repo.createPolicy(client, {
          ...payload,
          organizationId: orgId,
          policyCode,
          unitCostPkr,
          createdBy: tenantContext.userId || null
        });
        const hydrated = await repo.findPolicyById(client, orgId, created.id);
        await emitScmAudit(client, tenantContext, {
          action: 'SCM_POLICY_CREATED',
          entityType: 'SCM_POLICY',
          auditEntityType: 'POLICY',
          entityId: created.id,
          documentNumber: created.policy_code,
          summary: `Created replenishment policy ${created.policy_code} (${created.replenishment_method})`,
          metadata: { productId: created.product_id, locationId: created.location_id },
          context
        });
        return hydrated;
      }
    });
    return res.data;
  });
}

async function updatePolicy({
  pool,
  tenantContext,
  tenantCache = null,
  policyId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_POLICY_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findPolicyById(client, orgId, policyId);
    if (!existing) throw new NotFoundError('Replenishment policy was not found.');
    assertVersion(existing.version, expectedVersion, 'replenishment policy');

    await repo.updatePolicy(client, orgId, policyId, {
      ...payload,
      updatedBy: tenantContext.userId || null
    });
    const hydrated = await repo.findPolicyById(client, orgId, policyId);
    await emitScmAudit(client, tenantContext, {
      action: 'SCM_POLICY_UPDATED',
      entityType: 'SCM_POLICY',
      auditEntityType: 'POLICY',
      entityId: policyId,
      documentNumber: existing.policy_code,
      summary: `Updated replenishment policy ${existing.policy_code}`,
      metadata: { method: hydrated.replenishment_method, status: hydrated.status },
      context
    });
    return hydrated;
  });
}

async function listRuns({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listRuns(client, tenantContext.organizationId, filters)
  );
}

async function getRunById({ pool, tenantContext, tenantCache = null, runId }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const run = await repo.findRunById(client, tenantContext.organizationId, runId);
    if (!run) throw new NotFoundError('Replenishment run was not found.');
    return run;
  });
}

async function createReplenishmentRun({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_PLAN_RUN,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await runWithScmIdempotency(client, tenantContext, {
      operationScope: 'RUN_CREATE',
      idempotencyKey,
      requestPayload: payload,
      responseStatus: 201,
      execute: async () => {
        const orgId = tenantContext.organizationId;
        const company = await repo.findCompanyById(client, orgId, payload.companyId);
        if (!company) throw new NotFoundError('Company was not found.');
        if (payload.horizonEnd < payload.horizonStart) {
          throw new BusinessRuleError('horizonEnd cannot precede horizonStart.');
        }

        const policies = await repo.listPolicies(client, orgId, {
          status: 'ACTIVE',
          companyId: payload.companyId,
          limit: 250
        });
        const supplyDemandMap = await repo.loadDemandSupplyMap(client, orgId, {
          includeOpenSalesDemand: payload.includeOpenSalesDemand,
          includeManufacturingDemand: payload.includeManufacturingDemand
        });

        const evaluatedRecs = [];
        let totalShortfall = new Decimal(0);
        let totalEstimatedCost = new Decimal(0);

        for (const policy of policies) {
          const snap = supplyDemandMap.get(`${policy.product_id}|${policy.location_id}`) || null;
          const ev = domain.evaluateReplenishmentPolicy({
            policy,
            supplyDemandSnapshot: snap,
            horizonStart: payload.horizonStart
          });
          if (ev.needsAction) {
            const recNum = await repo.allocateScmSequence(client, orgId, 'SCM_REC', 'SCRC');
            totalShortfall = totalShortfall.plus(ev.recommendedQty);
            totalEstimatedCost = totalEstimatedCost.plus(ev.estimatedTotalCostPkr);
            evaluatedRecs.push({
              organizationId: orgId,
              policyId: policy.id,
              recommendationNumber: recNum,
              productId: policy.product_id,
              uomId: policy.uom_id,
              locationId: policy.location_id,
              warehouseId: policy.warehouse_id || null,
              sourceWarehouseId: policy.source_warehouse_id || null,
              preferredSupplierId: policy.preferred_supplier_id || null,
              actionType: ev.actionType,
              onHandQty: ev.onHandQty,
              reservedQty: ev.reservedQty,
              incomingPoQty: ev.incomingPoQty,
              openDemandQty: ev.openDemandQty,
              netAvailableQty: ev.netAvailableQty,
              targetStockQty: ev.targetStockQty,
              recommendedQty: ev.recommendedQty,
              leadTimeDays: policy.lead_time_days,
              suggestedOrderDate: ev.suggestedOrderDate,
              expectedArrivalDate: ev.expectedArrivalDate,
              estimatedUnitCostPkr: ev.estimatedUnitCostPkr,
              estimatedTotalCostPkr: ev.estimatedTotalCostPkr,
              priority: ev.priority,
              explanation: ev.explanation,
              calculationBreakdown: ev.calculationBreakdown
            });
          }
        }

        const runNumber = await repo.allocateScmSequence(client, orgId, 'SCM_RUN', 'SCR');
        const initialStatus = payload.submitImmediately ? 'PENDING_APPROVAL' : 'DRAFT';
        const createdRun = await repo.createRun(client, {
          organizationId: orgId,
          companyId: payload.companyId,
          branchId: payload.branchId || null,
          runNumber,
          runName: payload.runName,
          horizonStart: payload.horizonStart,
          horizonEnd: payload.horizonEnd,
          includeOpenSalesDemand: payload.includeOpenSalesDemand,
          includeManufacturingDemand: payload.includeManufacturingDemand,
          status: initialStatus,
          totalPoliciesEvaluated: policies.length,
          totalRecommendationsCount: evaluatedRecs.length,
          totalShortfallQty: totalShortfall.toFixed(4),
          estimatedTotalCostPkr: totalEstimatedCost.toFixed(4),
          notes: payload.notes || null,
          createdBy: tenantContext.userId || null,
          submittedBy: payload.submitImmediately ? tenantContext.userId || null : null
        });

        await repo.insertRecommendations(
          client,
          evaluatedRecs.map((r) => ({ ...r, runId: createdRun.id }))
        );

        const hydrated = await repo.findRunById(client, orgId, createdRun.id);
        await emitScmAudit(client, tenantContext, {
          action: 'SCM_REPLENISHMENT_RUN_CREATED',
          entityType: 'SCM_REPLENISHMENT_RUN',
          auditEntityType: 'REPLENISHMENT_RUN',
          entityId: createdRun.id,
          documentNumber: createdRun.run_number,
          summary: `Executed replenishment simulation ${createdRun.run_number} (${evaluatedRecs.length} recommendations across ${policies.length} policies)`,
          metadata: {
            status: initialStatus,
            recommendationCount: evaluatedRecs.length,
            estimatedTotalCostPkr: createdRun.estimated_total_cost_pkr
          },
          outboxEventType: 'SCM.REPLENISHMENT_RUN.CREATED',
          outboxPayload: {
            runId: createdRun.id,
            runNumber: createdRun.run_number,
            recommendationCount: evaluatedRecs.length
          },
          context
        });
        return hydrated;
      }
    });
    return res.data;
  });
}

async function decideRun({
  pool,
  tenantContext,
  tenantCache = null,
  runId,
  payload,
  expectedVersion,
  context = {}
}) {
  const perm =
    payload.decision === 'SUBMIT'
      ? PERMISSIONS.SCM_PLAN_RUN
      : PERMISSIONS.SCM_RECOMMENDATION_APPROVE;
  await authorizeScm({ pool, tenantContext, tenantCache, permissionCode: perm });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const run = await repo.findRunById(client, orgId, runId);
    if (!run) throw new NotFoundError('Replenishment run was not found.');
    assertVersion(run.version, expectedVersion, 'replenishment run');

    const transition = domain.validateRunDecision({
      run,
      decision: payload.decision,
      actorUserId: tenantContext.userId || null
    });

    await repo.updateRunDecision(client, orgId, runId, {
      nextRunStatus: transition.nextRunStatus,
      nextRecStatus: transition.nextRecStatus || null,
      rejectionReason: payload.rejectionReason || null,
      actorUserId: tenantContext.userId || null
    });

    const hydrated = await repo.findRunById(client, orgId, runId);
    await emitScmAudit(client, tenantContext, {
      action: `SCM_RUN_${payload.decision}`,
      entityType: 'SCM_REPLENISHMENT_RUN',
      auditEntityType: 'REPLENISHMENT_RUN',
      entityId: runId,
      documentNumber: run.run_number,
      summary: `Decided replenishment run ${run.run_number} -> ${hydrated.status}`,
      metadata: { decision: payload.decision, status: hydrated.status },
      outboxEventType: `SCM.REPLENISHMENT_RUN.${payload.decision}`,
      outboxPayload: { runId, runNumber: run.run_number, status: hydrated.status },
      context
    });
    return hydrated;
  });
}

async function convertRecommendation({
  pool,
  tenantContext,
  tenantCache = null,
  recommendationId,
  payload = {},
  idempotencyKey = null,
  context = {}
}) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_RECOMMENDATION_EXECUTE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await runWithScmIdempotency(client, tenantContext, {
      operationScope: 'REC_CONVERT',
      idempotencyKey,
      requestPayload: { recommendationId, ...payload },
      responseStatus: 200,
      execute: async () => {
        const orgId = tenantContext.organizationId;
        const rec = await repo.findRecommendationById(client, orgId, recommendationId);
        if (!rec) throw new NotFoundError('Replenishment recommendation was not found.');
        const run = await repo.findRunById(client, orgId, rec.run_id);
        if (!run) throw new NotFoundError('Parent replenishment run was not found.');

        domain.validateRecommendationExecution({ run, recommendation: rec });

        const targetType =
          payload.targetType ||
          (rec.action_type === 'TRANSFER' && (payload.sourceWarehouseId || rec.source_warehouse_id)
            ? 'WAREHOUSE_TRANSFER'
            : 'PURCHASE_REQUISITION');

        let convertedEntityType;
        let convertedEntityId;
        let convertedDocumentNumber;

        if (targetType === 'WAREHOUSE_TRANSFER') {
          const sourceWarehouseId = payload.sourceWarehouseId || rec.source_warehouse_id;
          const destWarehouseId = rec.warehouse_id;
          if (!sourceWarehouseId || !destWarehouseId) {
            throw new BusinessRuleError(
              'Both sourceWarehouseId and destination warehouseId are required to convert to a Warehouse Transfer.'
            );
          }
          const transfer = await warehouseService.createWarehouseTransferInTx(client, {
            pool,
            tenantContext,
            tenantCache,
            payload: {
              sourceWarehouseId,
              destinationWarehouseId: destWarehouseId,
              transferMode: 'STANDARD',
              priority: rec.priority === 'CRITICAL' ? 'URGENT' : rec.priority || 'NORMAL',
              submitForApproval: false,
              notes:
                payload.notes ||
                `Generated from approved SCM recommendation ${rec.recommendation_number}`,
              lines: [
                {
                  productId: rec.product_id,
                  uomId: rec.uom_id,
                  quantity: rec.recommended_qty
                }
              ]
            },
            context
          });
          convertedEntityType = 'WAREHOUSE_TRANSFER';
          convertedEntityId = transfer.id;
          convertedDocumentNumber = transfer.transferNumber;
        } else {
          const prPriority = rec.priority === 'CRITICAL' ? 'URGENT' : rec.priority || 'NORMAL';
          const requisition = await purchasingService.createRequisitionInTx(
            client,
            tenantContext,
            {
              companyId: run.company_id,
              branchId: run.branch_id || null,
              destinationLocationId: rec.location_id,
              destinationWarehouseId: rec.warehouse_id || null,
              preferredSupplierId: payload.supplierId || rec.preferred_supplier_id || null,
              title: `SCM Replenishment: ${rec.product_sku} (${rec.recommendation_number})`,
              priority: prPriority,
              neededByDate: rec.expected_arrival_date,
              currencyCode: 'PKR',
              justification: payload.notes || rec.explanation,
              submitImmediately: false,
              lines: [
                {
                  productId: rec.product_id,
                  uomId: rec.uom_id,
                  requestedQty: rec.recommended_qty,
                  estimatedUnitPrice: rec.estimated_unit_cost_pkr,
                  notes: `Recommendation ${rec.recommendation_number} (Run ${run.run_number})`
                }
              ]
            },
            context
          );
          convertedEntityType = 'PURCHASE_REQUISITION';
          convertedEntityId = requisition.id;
          convertedDocumentNumber = requisition.requisitionNumber;
        }

        const updatedRec = await repo.markRecommendationConverted(client, orgId, rec.id, {
          runId: run.id,
          entityType: convertedEntityType,
          entityId: convertedEntityId,
          documentNumber: convertedDocumentNumber,
          convertedBy: tenantContext.userId || null
        });

        await emitScmAudit(client, tenantContext, {
          action: 'SCM_RECOMMENDATION_CONVERTED',
          entityType: 'SCM_RECOMMENDATION',
          auditEntityType: 'RECOMMENDATION',
          entityId: rec.id,
          documentNumber: rec.recommendation_number,
          summary: `Converted ${rec.recommendation_number} -> ${convertedEntityType} ${convertedDocumentNumber}`,
          metadata: {
            convertedEntityType,
            convertedEntityId,
            convertedDocumentNumber
          },
          outboxEventType: 'SCM.RECOMMENDATION.CONVERTED',
          outboxPayload: {
            recommendationId: rec.id,
            convertedEntityType,
            convertedEntityId,
            convertedDocumentNumber
          },
          context
        });

        return {
          recommendation: updatedRec,
          convertedEntityType,
          convertedEntityId,
          convertedDocumentNumber
        };
      }
    });
    return res.data;
  });
}

async function exportRunCsv({ pool, tenantContext, tenantCache = null, runId, context = {} }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const run = await repo.findRunById(client, orgId, runId);
    if (!run) throw new NotFoundError('Replenishment run was not found.');

    const csv = stringify(
      run.recommendations.map((r) => ({
        runNumber: run.run_number,
        recommendationNumber: r.recommendation_number,
        productSku: r.product_sku,
        productName: r.product_name,
        locationCode: r.location_code,
        actionType: r.action_type,
        onHandQty: r.on_hand_qty,
        reservedQty: r.reserved_qty,
        incomingPoQty: r.incoming_po_qty,
        openDemandQty: r.open_demand_qty,
        netAvailableQty: r.net_available_qty,
        recommendedQty: r.recommended_qty,
        estimatedTotalCostPkr: r.estimated_total_cost_pkr,
        priority: r.priority,
        status: r.status,
        convertedDocumentNumber: r.converted_document_number || '',
        explanation: r.explanation
      })),
      {
        header: true,
        columns: [
          'runNumber',
          'recommendationNumber',
          'productSku',
          'productName',
          'locationCode',
          'actionType',
          'onHandQty',
          'reservedQty',
          'incomingPoQty',
          'openDemandQty',
          'netAvailableQty',
          'recommendedQty',
          'estimatedTotalCostPkr',
          'priority',
          'status',
          'convertedDocumentNumber',
          'explanation'
        ]
      }
    );

    await emitScmAudit(client, tenantContext, {
      action: 'SCM_RUN_EXPORTED',
      entityType: 'SCM_EXPORT',
      auditEntityType: 'EXPORT',
      entityId: run.id,
      documentNumber: run.run_number,
      summary: `Exported replenishment run ${run.run_number} CSV (${run.recommendations.length} lines)`,
      metadata: { rowCount: run.recommendations.length },
      context
    });
    return csv;
  });
}

async function listSupplierScorecards({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listSupplierScorecards(client, tenantContext.organizationId, filters)
  );
}

async function evaluateSupplierScorecard({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_PLAN_RUN,
    companyId: payload.companyId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, payload.supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const stats = await repo.loadSupplierPerformanceStats(client, orgId, {
      supplierId: payload.supplierId,
      periodStart: payload.periodStart,
      periodEnd: payload.periodEnd
    });

    const computed = domain.computeSupplierScorecard({
      ...stats,
      promisedLeadTimeDays: payload.promisedLeadTimeDays
    });
    const scorecardNumber = await repo.allocateScmSequence(client, orgId, 'SCM_SCR', 'SCRD');

    const created = await repo.createSupplierScorecard(client, {
      organizationId: orgId,
      companyId: payload.companyId,
      scorecardNumber,
      supplierId: payload.supplierId,
      evaluationPeriod: payload.evaluationPeriod,
      periodStart: payload.periodStart,
      periodEnd: payload.periodEnd,
      ...computed,
      notes: payload.notes || null,
      evaluatedBy: tenantContext.userId || null
    });

    await emitScmAudit(client, tenantContext, {
      action: 'SCM_SUPPLIER_SCORECARD_EVALUATED',
      entityType: 'SCM_SUPPLIER_SCORECARD',
      auditEntityType: 'SUPPLIER_SCORECARD',
      entityId: created.id,
      documentNumber: created.scorecard_number,
      summary: `Evaluated supplier ${supplier.supplier_code} scorecard ${created.scorecard_number} (score=${computed.overallScorePct}%, tier=${computed.performanceTier})`,
      metadata: {
        supplierCode: supplier.supplier_code,
        overallScorePct: computed.overallScorePct,
        performanceTier: computed.performanceTier
      },
      context
    });

    return {
      ...created,
      supplier_code: supplier.supplier_code,
      supplier_name: supplier.display_name || supplier.legal_name
    };
  });
}

async function listSupplyRisks({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listSupplyRisks(client, tenantContext.organizationId, filters)
  );
}

async function createSupplyRisk({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_RISK_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const riskNumber = await repo.allocateScmSequence(client, orgId, 'SCM_RSK', 'RSK');
    const created = await repo.createSupplyRisk(client, {
      ...payload,
      organizationId: orgId,
      riskNumber,
      identifiedBy: tenantContext.userId || null
    });
    const hydrated = await repo.findRiskById(client, orgId, created.id);
    await emitScmAudit(client, tenantContext, {
      action: 'SCM_SUPPLY_RISK_CREATED',
      entityType: 'SCM_SUPPLY_RISK',
      auditEntityType: 'SUPPLY_RISK',
      entityId: created.id,
      documentNumber: created.risk_number,
      summary: `Opened supply risk ${created.risk_number} (${created.risk_type}, ${created.severity})`,
      metadata: { riskType: created.risk_type, severity: created.severity },
      context
    });
    return hydrated;
  });
}

async function updateSupplyRisk({
  pool,
  tenantContext,
  tenantCache = null,
  riskId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_RISK_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findRiskById(client, orgId, riskId);
    if (!existing) throw new NotFoundError('Supply risk record was not found.');
    assertVersion(existing.version, expectedVersion, 'supply risk record');

    await repo.updateSupplyRisk(client, orgId, riskId, {
      ...payload,
      actorUserId: tenantContext.userId || null
    });
    const hydrated = await repo.findRiskById(client, orgId, riskId);
    await emitScmAudit(client, tenantContext, {
      action: 'SCM_SUPPLY_RISK_UPDATED',
      entityType: 'SCM_SUPPLY_RISK',
      auditEntityType: 'SUPPLY_RISK',
      entityId: riskId,
      documentNumber: existing.risk_number,
      summary: `Updated supply risk ${existing.risk_number} -> ${hydrated.status}`,
      metadata: { status: hydrated.status, severity: hydrated.severity },
      context
    });
    return hydrated;
  });
}

async function scanSupplyRisks({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_RISK_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const policies = await repo.listPolicies(client, orgId, {
      status: 'ACTIVE',
      companyId: payload.companyId
    });
    const supplyDemandMap = await repo.loadDemandSupplyMap(client, orgId);
    const scorecards = await repo.listSupplierScorecards(client, orgId, { limit: 100 });
    const existingOpen = await repo.listSupplyRisks(client, orgId, { status: 'OPEN', limit: 250 });

    const candidates = domain.detectSupplyRisks({
      policies,
      supplyDemandMap,
      scorecards,
      leadTimeSpikeRatio: payload.leadTimeSpikeRatio,
      minQualityPassRatePct: payload.minQualityPassRatePct
    });

    const createdRisks = [];
    for (const c of candidates) {
      const duplicate = existingOpen.find(
        (ex) =>
          ex.risk_type === c.riskType &&
          ex.product_id === c.productId &&
          ex.supplier_id === c.supplierId &&
          ex.location_id === c.locationId
      );
      if (!duplicate) {
        const riskNumber = await repo.allocateScmSequence(client, orgId, 'SCM_RSK', 'RSK');
        const created = await repo.createSupplyRisk(client, {
          organizationId: orgId,
          companyId: payload.companyId,
          branchId: payload.branchId || null,
          riskNumber,
          ...c,
          identifiedBy: tenantContext.userId || null
        });
        createdRisks.push(created);
      }
    }

    await emitScmAudit(client, tenantContext, {
      action: 'SCM_SUPPLY_RISK_SCAN_COMPLETED',
      entityType: 'SCM_SUPPLY_RISK',
      auditEntityType: 'SUPPLY_RISK',
      entityId: orgId,
      documentNumber: 'RISK-SCAN',
      summary: `Supply risk scan detected ${candidates.length} exception(s), created ${createdRisks.length} new risk record(s)`,
      metadata: { detectedCount: candidates.length, createdCount: createdRisks.length },
      context
    });

    return {
      detectedCount: candidates.length,
      createdCount: createdRisks.length,
      createdRisks
    };
  });
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeScm({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAuditEvents(client, tenantContext.organizationId, filters)
  );
}

module.exports = {
  getOverview,
  listPolicies,
  createPolicy,
  updatePolicy,
  listRuns,
  getRunById,
  createReplenishmentRun,
  decideRun,
  convertRecommendation,
  exportRunCsv,
  listSupplierScorecards,
  evaluateSupplierScorecard,
  listSupplyRisks,
  createSupplyRisk,
  updateSupplyRisk,
  scanSupplyRisks,
  listAuditEvents
};
