'use strict';

const { stringify } = require('csv-stringify/sync');
const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../tenancy');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../utils/errors');
const warehouseService = require('../../warehouse');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeQuality,
  emitQualityAudit,
  runWithQualityIdempotency
} = require('./qmSupport');

async function getOverview({ pool, tenantContext, tenantCache = null }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const metrics = await repo.getQualityMetrics(client, orgId);
    const recentInspections = await repo.listInspections(client, orgId, { limit: 10 });
    const activeHolds = await repo.listQualityHolds(client, orgId, {
      status: 'ACTIVE',
      limit: 10
    });
    const openNcrs = await repo.listNcrs(client, orgId, { limit: 10 });
    return {
      metrics,
      recentInspections,
      activeHolds,
      openNcrs
    };
  });
}

async function listPlans({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPlans(client, tenantContext.organizationId, filters)
  );
}

async function getPlanById({ pool, tenantContext, tenantCache = null, planId }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const plan = await repo.findPlanById(client, tenantContext.organizationId, planId);
    if (!plan) throw new NotFoundError('Inspection plan was not found.');
    return plan;
  });
}

async function createPlan({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_PLAN_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const result = await runWithQualityIdempotency(client, tenantContext, {
      operationScope: 'PLAN_CREATE',
      idempotencyKey,
      requestPayload: payload,
      responseStatus: 201,
      execute: async () => {
        const orgId = tenantContext.organizationId;
        const company = await repo.findCompanyById(client, orgId, payload.companyId);
        if (!company) throw new NotFoundError('Company was not found.');
        if (payload.branchId) {
          const branch = await repo.findBranchById(client, orgId, payload.branchId);
          if (!branch) throw new NotFoundError('Branch was not found.');
        }
        if (payload.productId) {
          const prod = await repo.findProductById(client, orgId, payload.productId);
          if (!prod) throw new NotFoundError('Product was not found.');
        }
        if (payload.productCategoryId) {
          const cat = await repo.findProductCategoryById(client, orgId, payload.productCategoryId);
          if (!cat) throw new NotFoundError('Product category was not found.');
        }

        const normalizedCheckpoints = domain.validateCheckpointDefinitions(payload.checkpoints);
        for (const cp of normalizedCheckpoints) {
          if (cp.uomId) {
            const uom = await repo.findUomById(client, orgId, cp.uomId);
            if (!uom) throw new NotFoundError(`Checkpoint UOM '${cp.uomId}' was not found.`);
          }
        }

        const planCode =
          payload.planCode || (await repo.allocateQmSequence(client, orgId, 'QM_PLAN', 'QPL'));
        const created = await repo.createInspectionPlan(client, {
          organizationId: orgId,
          companyId: payload.companyId,
          branchId: payload.branchId || null,
          planCode,
          planName: payload.planName,
          inspectionStage: payload.inspectionStage,
          productId: payload.productId || null,
          productCategoryId: payload.productCategoryId || null,
          samplingType: payload.samplingType,
          sampleSizeValue: payload.sampleSizeValue,
          aqlPercent: payload.aqlPercent,
          autoHoldOnFail: payload.autoHoldOnFail,
          status: payload.status,
          notes: payload.notes || null,
          createdBy: tenantContext.userId || null
        });
        await repo.replacePlanCheckpoints(client, orgId, created.id, normalizedCheckpoints);
        const hydrated = await repo.findPlanById(client, orgId, created.id);

        await emitQualityAudit(client, tenantContext, {
          action: 'QM_PLAN_CREATED',
          entityType: 'QM_INSPECTION_PLAN',
          auditEntityType: 'INSPECTION_PLAN',
          entityId: created.id,
          documentNumber: created.plan_code,
          summary: `Created inspection plan ${created.plan_code} (${created.inspection_stage})`,
          metadata: {
            stage: created.inspection_stage,
            checkpointCount: normalizedCheckpoints.length
          },
          context
        });
        return hydrated;
      }
    });
    return result.data;
  });
}

async function updatePlan({
  pool,
  tenantContext,
  tenantCache = null,
  planId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_PLAN_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findPlanById(client, orgId, planId);
    if (!existing) throw new NotFoundError('Inspection plan was not found.');
    assertVersion(existing.version, expectedVersion, 'inspection plan');

    await repo.updateInspectionPlan(client, orgId, planId, {
      ...payload,
      updatedBy: tenantContext.userId || null
    });

    if (payload.checkpoints) {
      const normalized = domain.validateCheckpointDefinitions(payload.checkpoints);
      await repo.replacePlanCheckpoints(client, orgId, planId, normalized);
    }

    const hydrated = await repo.findPlanById(client, orgId, planId);
    await emitQualityAudit(client, tenantContext, {
      action: 'QM_PLAN_UPDATED',
      entityType: 'QM_INSPECTION_PLAN',
      auditEntityType: 'INSPECTION_PLAN',
      entityId: planId,
      documentNumber: existing.plan_code,
      summary: `Updated inspection plan ${existing.plan_code}`,
      metadata: { status: hydrated.status },
      context
    });
    return hydrated;
  });
}

async function listInspections({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listInspections(client, tenantContext.organizationId, filters)
  );
}

async function getInspectionById({ pool, tenantContext, tenantCache = null, inspectionId }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const inspection = await repo.findInspectionById(
      client,
      tenantContext.organizationId,
      inspectionId
    );
    if (!inspection) throw new NotFoundError('Quality inspection was not found.');
    return inspection;
  });
}

async function createInspection({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_INSPECTION_EXECUTE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const result = await runWithQualityIdempotency(client, tenantContext, {
      operationScope: 'INSPECTION_CREATE',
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
          if (!wh) throw new NotFoundError('Warehouse was not found.');
        }

        let plan = null;
        if (payload.planId) {
          plan = await repo.findPlanById(client, orgId, payload.planId);
          if (!plan) throw new NotFoundError('Referenced inspection plan was not found.');
        }

        let lot = null;
        let resolvedBatchNumber = payload.batchNumber || null;
        if (payload.lotId) {
          lot = await repo.findLotById(client, orgId, payload.lotId);
          if (!lot) throw new NotFoundError('Referenced warehouse lot was not found.');
          resolvedBatchNumber = resolvedBatchNumber || lot.batch_number;
        } else if (resolvedBatchNumber) {
          lot = await repo.findLotByProductBatch(client, orgId, product.id, resolvedBatchNumber);
        }

        const sampleQty =
          payload.sampleQty ||
          domain.computeSampleQty({
            inspectedQty: payload.inspectedQty,
            samplingType: plan?.sampling_type || 'FIXED_QTY',
            sampleSizeValue: plan?.sample_size_value || '1.0000'
          });

        const inspectionNumber = await repo.allocateQmSequence(
          client,
          orgId,
          'QM_INSPECTION',
          'INS'
        );

        const created = await repo.createInspection(client, {
          organizationId: orgId,
          companyId: payload.companyId,
          branchId: payload.branchId || null,
          inspectionNumber,
          planId: plan?.id || null,
          inspectionStage: payload.inspectionStage,
          sourceType: payload.sourceType,
          sourceReference: payload.sourceReference || null,
          sourceId: payload.sourceId || null,
          productId: product.id,
          uomId: uom.id,
          locationId: location.id,
          warehouseId: payload.warehouseId || null,
          lotId: lot?.id || payload.lotId || null,
          batchNumber: resolvedBatchNumber,
          inspectedQty: payload.inspectedQty,
          sampleQty,
          inspectorNotes: payload.inspectorNotes || null,
          createdBy: tenantContext.userId || null
        });

        const hydrated = await repo.findInspectionById(client, orgId, created.id);
        await emitQualityAudit(client, tenantContext, {
          action: 'QM_INSPECTION_CREATED',
          entityType: 'QM_INSPECTION',
          auditEntityType: 'INSPECTION',
          entityId: created.id,
          documentNumber: created.inspection_number,
          summary: `Created ${created.inspection_stage} inspection ${created.inspection_number} for ${product.sku}`,
          metadata: { sourceType: created.source_type, lotId: created.lot_id },
          outboxEventType: 'QUALITY.INSPECTION.CREATED',
          outboxPayload: {
            inspectionId: created.id,
            inspectionNumber: created.inspection_number,
            productId: created.product_id
          },
          context
        });
        return hydrated;
      }
    });
    return result.data;
  });
}

async function recordInspectionResults({
  pool,
  tenantContext,
  tenantCache = null,
  inspectionId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_INSPECTION_EXECUTE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const inspection = await repo.findInspectionById(client, orgId, inspectionId);
    if (!inspection) throw new NotFoundError('Quality inspection was not found.');
    assertVersion(inspection.version, expectedVersion, 'quality inspection');

    if (
      inspection.disposition !== 'PENDING' ||
      ['PASSED', 'FAILED', 'CONDITIONALLY_APPROVED', 'CANCELLED'].includes(inspection.status)
    ) {
      throw new ConflictError(
        `Inspection ${inspection.inspection_number} is already finalized ('${inspection.status}') and results cannot be modified.`
      );
    }

    const plan = inspection.plan_id
      ? await repo.findPlanById(client, orgId, inspection.plan_id)
      : null;
    const cpById = new Map((plan?.checkpoints || []).map((cp) => [cp.id, cp]));
    const cpByCode = new Map((plan?.checkpoints || []).map((cp) => [cp.checkpoint_code, cp]));

    const evaluatedRows = payload.results.map((line, index) => {
      const checkpoint =
        (line.checkpointId && cpById.get(line.checkpointId)) ||
        (line.checkpointCode && cpByCode.get(String(line.checkpointCode).trim().toUpperCase())) ||
        null;

      const checkType = checkpoint?.check_type || line.checkType;
      if (!checkType) {
        throw new BusinessRuleError(
          `Result line ${index + 1} must reference a valid checkpoint or specify checkType.`
        );
      }

      const evaluation = domain.evaluateCheckpointMeasurement({
        checkpoint,
        measurement: { ...line, checkType }
      });

      return {
        checkpointId: checkpoint?.id || line.checkpointId || null,
        lineNo: line.lineNo || index + 1,
        checkpointCode:
          checkpoint?.checkpoint_code || String(line.checkpointCode || `CHK-${index + 1}`),
        checkpointName:
          checkpoint?.checkpoint_name || String(line.checkpointName || `Checkpoint ${index + 1}`),
        checkType,
        isCritical: evaluation.isCritical,
        measuredValue: line.measuredValue ?? null,
        measuredBoolean: line.measuredBoolean ?? null,
        measuredGrade: line.measuredGrade ? String(line.measuredGrade).trim().toUpperCase() : null,
        sampleUnitNo: line.sampleUnitNo || 1,
        defectCount: line.defectCount || 0,
        defectCode: line.defectCode || null,
        isPassed: evaluation.isPassed,
        evaluationNote: evaluation.evaluationNote
      };
    });

    const summary = domain.evaluateInspectionBatch({
      inspectedQty: inspection.inspected_qty,
      sampleQty: inspection.sample_qty,
      aqlPercent: inspection.aql_percent || '0.0000',
      evaluatedResults: evaluatedRows,
      explicitPassedQty: payload.passedQty,
      explicitFailedQty: payload.failedQty
    });

    await repo.replaceInspectionResults(
      client,
      orgId,
      inspectionId,
      evaluatedRows,
      tenantContext.userId || null
    );

    const nextStatus = payload.submitForApproval ? 'PENDING_APPROVAL' : 'IN_PROGRESS';
    await repo.updateInspectionEvaluation(client, orgId, inspectionId, {
      passedQty: summary.passedQty,
      failedQty: summary.failedQty,
      status: nextStatus,
      inspectorNotes: payload.inspectorNotes || null,
      submittedBy: payload.submitForApproval ? tenantContext.userId || null : null,
      updatedBy: tenantContext.userId || null
    });

    const hydrated = await repo.findInspectionById(client, orgId, inspectionId);
    await emitQualityAudit(client, tenantContext, {
      action: payload.submitForApproval
        ? 'QM_INSPECTION_SUBMITTED'
        : 'QM_INSPECTION_RESULTS_RECORDED',
      entityType: 'QM_INSPECTION',
      auditEntityType: 'INSPECTION',
      entityId: inspectionId,
      documentNumber: inspection.inspection_number,
      summary: `${payload.submitForApproval ? 'Submitted' : 'Recorded'} results for ${inspection.inspection_number} (passed=${summary.passedQty}, failed=${summary.failedQty})`,
      metadata: summary,
      context
    });

    return {
      ...hydrated,
      evaluationSummary: summary
    };
  });
}

async function approveDisposition({
  pool,
  tenantContext,
  tenantCache = null,
  inspectionId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_DISPOSITION_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const inspection = await repo.findInspectionById(client, orgId, inspectionId);
    if (!inspection) throw new NotFoundError('Quality inspection was not found.');
    assertVersion(inspection.version, expectedVersion, 'quality inspection');

    const decision = domain.validateDispositionTransition({
      inspection,
      disposition: payload.disposition,
      actorUserId: tenantContext.userId || null
    });

    let certificateNumber = null;
    if (payload.disposition === 'ACCEPT') {
      certificateNumber = await repo.allocateQmSequence(client, orgId, 'QM_COA', 'COA');
    }

    await repo.finalizeInspectionDisposition(client, orgId, inspectionId, {
      status: decision.nextStatus,
      disposition: payload.disposition,
      certificateNumber,
      dispositionNotes: payload.dispositionNotes || null,
      rejectionReason: payload.rejectionReason || null,
      approvedBy: tenantContext.userId || null
    });

    // Update linked warehouse lot QC status atomically when batch/lot is tracked
    if (inspection.lot_id) {
      await warehouseService.updateLotQcStatusInTx(client, tenantContext, {
        lotId: inspection.lot_id,
        payload: {
          qcStatus: decision.targetLotQcStatus,
          qcNotes:
            payload.dispositionNotes ||
            payload.rejectionReason ||
            `Quality inspection ${inspection.inspection_number} disposition: ${payload.disposition}`
        },
        context
      });
    }

    let createdHold = null;
    if (decision.shouldCreateHold && payload.createHoldOnReject !== false) {
      const holdNumber = await repo.allocateQmSequence(client, orgId, 'QM_HOLD', 'HLD');
      const heldQty =
        Number(inspection.failed_qty || 0) > 0 ? inspection.failed_qty : inspection.inspected_qty;
      createdHold = await repo.createQualityHold(client, {
        organizationId: orgId,
        companyId: inspection.company_id,
        branchId: inspection.branch_id || null,
        holdNumber,
        inspectionId: inspection.id,
        productId: inspection.product_id,
        locationId: inspection.location_id,
        warehouseId: inspection.warehouse_id || null,
        lotId: inspection.lot_id || null,
        batchNumber: inspection.batch_number || null,
        heldQty,
        holdType: decision.holdType,
        reason:
          payload.rejectionReason ||
          payload.dispositionNotes ||
          `Automatic hold from ${inspection.inspection_number} (${payload.disposition})`,
        placedBy: tenantContext.userId || null
      });

      await emitQualityAudit(client, tenantContext, {
        action: 'QM_HOLD_CREATED',
        entityType: 'QM_QUALITY_HOLD',
        auditEntityType: 'QUALITY_HOLD',
        entityId: createdHold.id,
        documentNumber: createdHold.hold_number,
        summary: `Placed ${createdHold.hold_type} ${createdHold.hold_number} for ${createdHold.held_qty} units`,
        metadata: { inspectionNumber: inspection.inspection_number },
        outboxEventType: 'QUALITY.HOLD.PLACED',
        outboxPayload: {
          holdId: createdHold.id,
          holdNumber: createdHold.hold_number,
          productId: createdHold.product_id,
          locationId: createdHold.location_id,
          batchNumber: createdHold.batch_number
        },
        context
      });
    }

    let createdNcr = null;
    if (decision.shouldCreateHold && payload.createNcrOnReject) {
      const ncrNumber = await repo.allocateQmSequence(client, orgId, 'QM_NCR', 'NCR');
      const affectedQty =
        Number(inspection.failed_qty || 0) > 0 ? inspection.failed_qty : inspection.inspected_qty;
      createdNcr = await repo.createNcr(client, {
        organizationId: orgId,
        companyId: inspection.company_id,
        branchId: inspection.branch_id || null,
        ncrNumber,
        inspectionId: inspection.id,
        holdId: createdHold?.id || null,
        productId: inspection.product_id,
        locationId: inspection.location_id,
        lotId: inspection.lot_id || null,
        batchNumber: inspection.batch_number || null,
        defectCategory: payload.defectCategory || 'FUNCTIONAL',
        severity: payload.severity || 'MAJOR',
        affectedQty,
        estimatedCostPkr: payload.estimatedCostPkr || '0.0000',
        currencyCode: 'PKR',
        problemStatement:
          payload.rejectionReason ||
          payload.dispositionNotes ||
          `Inspection ${inspection.inspection_number} failed and resulted in ${payload.disposition}`,
        requiresCapa: true,
        reportedBy: tenantContext.userId || null
      });
    }

    const hydrated = await repo.findInspectionById(client, orgId, inspectionId);
    await emitQualityAudit(client, tenantContext, {
      action: 'QM_DISPOSITION_APPROVED',
      entityType: 'QM_INSPECTION',
      auditEntityType: certificateNumber ? 'COA' : 'INSPECTION',
      entityId: inspectionId,
      documentNumber: certificateNumber || inspection.inspection_number,
      summary: `Approved disposition '${payload.disposition}' for ${inspection.inspection_number}${certificateNumber ? ` (COA ${certificateNumber})` : ''}`,
      metadata: {
        disposition: payload.disposition,
        certificateNumber,
        holdNumber: createdHold?.hold_number || null,
        ncrNumber: createdNcr?.ncr_number || null
      },
      outboxEventType: 'QUALITY.INSPECTION.DISPOSITIONED',
      outboxPayload: {
        inspectionId,
        inspectionNumber: inspection.inspection_number,
        disposition: payload.disposition,
        certificateNumber,
        holdId: createdHold?.id || null,
        ncrId: createdNcr?.id || null
      },
      context
    });

    return {
      inspection: hydrated,
      createdHold,
      createdNcr
    };
  });
}

async function getCertificateOfAnalysis({ pool, tenantContext, tenantCache = null, inspectionId }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const inspection = await repo.findInspectionById(
      client,
      tenantContext.organizationId,
      inspectionId
    );
    if (!inspection) throw new NotFoundError('Quality inspection was not found.');
    if (!inspection.certificate_number || inspection.disposition !== 'ACCEPT') {
      throw new BusinessRuleError(
        `Certificate of Analysis is only available for accepted inspections (${inspection.inspection_number} is '${inspection.disposition}').`
      );
    }
    return {
      certificateNumber: inspection.certificate_number,
      inspectionNumber: inspection.inspection_number,
      inspectionStage: inspection.inspection_stage,
      productSku: inspection.product_sku,
      productName: inspection.product_name,
      uomCode: inspection.uom_code,
      batchNumber: inspection.batch_number,
      inspectedQty: inspection.inspected_qty,
      passedQty: inspection.passed_qty,
      failedQty: inspection.failed_qty,
      disposition: inspection.disposition,
      approvedAt: inspection.approved_at,
      approvedBy: inspection.approved_by,
      checkpoints: inspection.results
    };
  });
}

async function exportInspectionsCsv({
  pool,
  tenantContext,
  tenantCache = null,
  filters = {},
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const rows = await repo.listInspections(client, orgId, filters);
    const records = rows.map((r) => ({
      inspectionNumber: r.inspection_number,
      stage: r.inspection_stage,
      sourceType: r.source_type,
      sourceReference: r.source_reference || '',
      productSku: r.product_sku,
      productName: r.product_name,
      batchNumber: r.batch_number || '',
      inspectedQty: r.inspected_qty,
      sampleQty: r.sample_qty,
      passedQty: r.passed_qty,
      failedQty: r.failed_qty,
      status: r.status,
      disposition: r.disposition,
      certificateNumber: r.certificate_number || '',
      currency: r.currency_code || 'PKR'
    }));

    const csv = stringify(records, {
      header: true,
      columns: [
        'inspectionNumber',
        'stage',
        'sourceType',
        'sourceReference',
        'productSku',
        'productName',
        'batchNumber',
        'inspectedQty',
        'sampleQty',
        'passedQty',
        'failedQty',
        'status',
        'disposition',
        'certificateNumber',
        'currency'
      ]
    });

    await emitQualityAudit(client, tenantContext, {
      action: 'QM_INSPECTIONS_EXPORTED',
      entityType: 'QM_EXPORT',
      auditEntityType: 'EXPORT',
      entityId: orgId,
      documentNumber: 'QUALITY-CSV',
      summary: `Exported ${records.length} quality inspection record(s) to CSV`,
      metadata: { rowCount: records.length },
      context
    });

    return csv;
  });
}

async function listQualityHolds({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listQualityHolds(client, tenantContext.organizationId, filters)
  );
}

async function createQualityHold({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_INSPECTION_EXECUTE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const product = await repo.findProductById(client, orgId, payload.productId);
    if (!product) throw new NotFoundError('Product was not found.');
    const location = await repo.findLocationById(client, orgId, payload.locationId);
    if (!location) throw new NotFoundError('Location was not found.');

    const holdNumber = await repo.allocateQmSequence(client, orgId, 'QM_HOLD', 'HLD');
    const created = await repo.createQualityHold(client, {
      organizationId: orgId,
      companyId: payload.companyId,
      branchId: payload.branchId || null,
      holdNumber,
      inspectionId: payload.inspectionId || null,
      productId: product.id,
      locationId: location.id,
      warehouseId: payload.warehouseId || null,
      lotId: payload.lotId || null,
      batchNumber: payload.batchNumber || null,
      heldQty: payload.heldQty,
      holdType: payload.holdType,
      reason: payload.reason,
      placedBy: tenantContext.userId || null
    });

    if (created.lot_id) {
      const targetQc = payload.holdType === 'QUARANTINE' ? 'QUARANTINE' : 'HOLD';
      await warehouseService.updateLotQcStatusInTx(client, tenantContext, {
        lotId: created.lot_id,
        payload: { qcStatus: targetQc, qcNotes: payload.reason },
        context
      });
    }

    const hydrated = await repo.findHoldById(client, orgId, created.id);
    await emitQualityAudit(client, tenantContext, {
      action: 'QM_HOLD_CREATED',
      entityType: 'QM_QUALITY_HOLD',
      auditEntityType: 'QUALITY_HOLD',
      entityId: created.id,
      documentNumber: created.hold_number,
      summary: `Created manual ${created.hold_type} ${created.hold_number} (${created.held_qty} units)`,
      metadata: { reason: created.reason },
      context
    });
    return hydrated;
  });
}

async function resolveQualityHold({
  pool,
  tenantContext,
  tenantCache = null,
  holdId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_HOLD_OVERRIDE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const hold = await repo.findHoldById(client, orgId, holdId);
    if (!hold) throw new NotFoundError('Quality hold was not found.');
    assertVersion(hold.version, expectedVersion, 'quality hold');

    const resolution = domain.validateHoldResolution({ hold, action: payload.action });
    await repo.resolveQualityHold(client, orgId, holdId, {
      status: resolution.nextStatus,
      overrideReason: payload.action === 'OVERRIDE' ? payload.reason : null,
      releaseNotes: payload.action !== 'OVERRIDE' ? payload.reason : null,
      resolvedBy: tenantContext.userId || null,
      approvedBy: tenantContext.userId || null
    });

    if (hold.lot_id) {
      await warehouseService.updateLotQcStatusInTx(client, tenantContext, {
        lotId: hold.lot_id,
        payload: {
          qcStatus: resolution.targetLotQcStatus,
          qcNotes: `Quality hold ${hold.hold_number} ${payload.action}: ${payload.reason}`
        },
        context
      });
    }

    const hydrated = await repo.findHoldById(client, orgId, holdId);
    await emitQualityAudit(client, tenantContext, {
      action: `QM_HOLD_${resolution.nextStatus}`,
      entityType: 'QM_QUALITY_HOLD',
      auditEntityType: 'QUALITY_HOLD',
      entityId: holdId,
      documentNumber: hold.hold_number,
      summary: `Resolved hold ${hold.hold_number} via ${payload.action}: ${payload.reason}`,
      metadata: { action: payload.action, nextStatus: resolution.nextStatus },
      outboxEventType: 'QUALITY.HOLD.RESOLVED',
      outboxPayload: {
        holdId,
        holdNumber: hold.hold_number,
        action: payload.action,
        status: resolution.nextStatus
      },
      context
    });
    return hydrated;
  });
}

async function listNcrs({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listNcrs(client, tenantContext.organizationId, filters)
  );
}

async function getNcrById({ pool, tenantContext, tenantCache = null, ncrId }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const ncr = await repo.findNcrById(client, tenantContext.organizationId, ncrId);
    if (!ncr) throw new NotFoundError('Nonconformance report was not found.');
    return ncr;
  });
}

async function createNcr({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_NCR_CAPA_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const product = await repo.findProductById(client, orgId, payload.productId);
    if (!product) throw new NotFoundError('Product was not found.');

    const ncrNumber = await repo.allocateQmSequence(client, orgId, 'QM_NCR', 'NCR');
    const created = await repo.createNcr(client, {
      organizationId: orgId,
      companyId: payload.companyId,
      branchId: payload.branchId || null,
      ncrNumber,
      inspectionId: payload.inspectionId || null,
      holdId: payload.holdId || null,
      productId: product.id,
      locationId: payload.locationId || null,
      lotId: payload.lotId || null,
      batchNumber: payload.batchNumber || null,
      defectCategory: payload.defectCategory,
      severity: payload.severity,
      affectedQty: payload.affectedQty,
      estimatedCostPkr: payload.estimatedCostPkr,
      currencyCode: payload.currencyCode || 'PKR',
      problemStatement: payload.problemStatement,
      containmentAction: payload.containmentAction || null,
      requiresCapa: payload.requiresCapa,
      reportedBy: tenantContext.userId || null
    });

    const hydrated = await repo.findNcrById(client, orgId, created.id);
    await emitQualityAudit(client, tenantContext, {
      action: 'QM_NCR_CREATED',
      entityType: 'QM_NCR',
      auditEntityType: 'NCR',
      entityId: created.id,
      documentNumber: created.ncr_number,
      summary: `Opened NCR ${created.ncr_number} (${created.severity}) for ${product.sku}`,
      metadata: { defectCategory: created.defect_category, severity: created.severity },
      context
    });
    return hydrated;
  });
}

async function updateNcr({
  pool,
  tenantContext,
  tenantCache = null,
  ncrId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_NCR_CAPA_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const ncr = await repo.findNcrById(client, orgId, ncrId);
    if (!ncr) throw new NotFoundError('Nonconformance report was not found.');
    assertVersion(ncr.version, expectedVersion, 'nonconformance report');

    domain.validateNcrTransition({
      ncr,
      nextStatus: payload.status || null,
      capas: ncr.capas || []
    });

    await repo.updateNcr(client, orgId, ncrId, {
      status: payload.status || null,
      defectCategory: payload.defectCategory || null,
      severity: payload.severity || null,
      rootCause: payload.rootCause,
      containmentAction: payload.containmentAction,
      estimatedCostPkr: payload.estimatedCostPkr || null,
      requiresCapa: payload.requiresCapa ?? null,
      investigatedBy:
        payload.rootCause !== undefined || payload.status === 'UNDER_INVESTIGATION'
          ? tenantContext.userId || null
          : null,
      closedBy: payload.status === 'CLOSED' ? tenantContext.userId || null : null
    });

    const hydrated = await repo.findNcrById(client, orgId, ncrId);
    await emitQualityAudit(client, tenantContext, {
      action: payload.status === 'CLOSED' ? 'QM_NCR_CLOSED' : 'QM_NCR_UPDATED',
      entityType: 'QM_NCR',
      auditEntityType: 'NCR',
      entityId: ncrId,
      documentNumber: ncr.ncr_number,
      summary: `Updated NCR ${ncr.ncr_number} -> ${hydrated.status}`,
      metadata: { status: hydrated.status },
      context
    });
    return hydrated;
  });
}

async function listCapas({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listCapas(client, tenantContext.organizationId, filters)
  );
}

async function createCapa({
  pool,
  tenantContext,
  tenantCache = null,
  ncrId,
  payload,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_NCR_CAPA_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const ncr = await repo.findNcrById(client, orgId, ncrId);
    if (!ncr) throw new NotFoundError('Referenced NCR was not found.');

    const capaNumber = await repo.allocateQmSequence(client, orgId, 'QM_CAPA', 'CAPA');
    const created = await repo.createCapa(client, {
      organizationId: orgId,
      ncrId,
      capaNumber,
      actionType: payload.actionType,
      title: payload.title,
      actionPlan: payload.actionPlan,
      ownerUserId: payload.ownerUserId || tenantContext.userId || null,
      dueDate: payload.dueDate,
      effectivenessCriteria: payload.effectivenessCriteria || null
    });

    if (ncr.status === 'OPEN' || ncr.status === 'UNDER_INVESTIGATION') {
      await repo.updateNcr(client, orgId, ncrId, { status: 'CAPA_REQUIRED' });
    }

    await emitQualityAudit(client, tenantContext, {
      action: 'QM_CAPA_CREATED',
      entityType: 'QM_CAPA',
      auditEntityType: 'CAPA',
      entityId: created.id,
      documentNumber: created.capa_number,
      summary: `Created ${created.action_type} CAPA ${created.capa_number} for NCR ${ncr.ncr_number}`,
      metadata: { ncrNumber: ncr.ncr_number, dueDate: created.due_date },
      context
    });
    return created;
  });
}

async function updateCapa({
  pool,
  tenantContext,
  tenantCache = null,
  capaId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_NCR_CAPA_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findCapaById(client, orgId, capaId);
    if (!existing) throw new NotFoundError('CAPA record was not found.');
    assertVersion(existing.version, expectedVersion, 'CAPA record');

    domain.validateCapaTransition({ capa: existing, nextStatus: payload.status });
    const updated = await repo.updateCapa(client, orgId, capaId, {
      status: payload.status,
      verificationNotes: payload.verificationNotes || null,
      actorUserId: tenantContext.userId || null
    });

    await emitQualityAudit(client, tenantContext, {
      action: `QM_CAPA_${payload.status}`,
      entityType: 'QM_CAPA',
      auditEntityType: 'CAPA',
      entityId: capaId,
      documentNumber: existing.capa_number,
      summary: `Updated CAPA ${existing.capa_number} -> ${payload.status}`,
      metadata: { ncrNumber: existing.ncr_number, status: payload.status },
      context
    });
    return updated;
  });
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeQuality({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.QUALITY_QUALITY_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAuditEvents(client, tenantContext.organizationId, filters)
  );
}

module.exports = {
  getOverview,
  listPlans,
  getPlanById,
  createPlan,
  updatePlan,
  listInspections,
  getInspectionById,
  createInspection,
  recordInspectionResults,
  approveDisposition,
  getCertificateOfAnalysis,
  exportInspectionsCsv,
  listQualityHolds,
  createQualityHold,
  resolveQualityHold,
  listNcrs,
  getNcrById,
  createNcr,
  updateNcr,
  listCapas,
  createCapa,
  updateCapa,
  listAuditEvents
};
