'use strict';

const { formatDateColumn } = require('./qmCommon.repository');

async function createInspectionPlan(
  client,
  {
    organizationId,
    companyId,
    branchId = null,
    planCode,
    planName,
    inspectionStage,
    productId = null,
    productCategoryId = null,
    samplingType = 'FIXED_QTY',
    sampleSizeValue = '1.0000',
    aqlPercent = '0.0000',
    autoHoldOnFail = true,
    status = 'ACTIVE',
    notes = null,
    createdBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO qm_inspection_plans (
       organization_id, company_id, branch_id, plan_code, plan_name, inspection_stage,
       product_id, product_category_id, sampling_type, sample_size_value, aql_percent,
       auto_hold_on_fail, status, notes, created_by, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)
     RETURNING *`,
    [
      organizationId,
      companyId,
      branchId,
      planCode,
      planName,
      inspectionStage,
      productId,
      productCategoryId,
      samplingType,
      sampleSizeValue,
      aqlPercent,
      Boolean(autoHoldOnFail),
      status,
      notes,
      createdBy
    ]
  );
  return rows[0];
}

async function replacePlanCheckpoints(client, organizationId, planId, checkpoints) {
  await client.query(
    `DELETE FROM qm_inspection_checkpoints WHERE organization_id = $1 AND plan_id = $2`,
    [organizationId, planId]
  );

  const inserted = [];
  for (const cp of checkpoints) {
    const { rows } = await client.query(
      `INSERT INTO qm_inspection_checkpoints (
         organization_id, plan_id, line_no, checkpoint_code, checkpoint_name,
         check_type, uom_id, target_value, min_value, max_value,
         expected_boolean, acceptable_grades, is_critical, instructions
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14)
       RETURNING *`,
      [
        organizationId,
        planId,
        cp.lineNo,
        cp.checkpointCode,
        cp.checkpointName,
        cp.checkType,
        cp.uomId || null,
        cp.targetValue ?? null,
        cp.minValue ?? null,
        cp.maxValue ?? null,
        cp.expectedBoolean ?? null,
        JSON.stringify(cp.acceptableGrades || ['A', 'B']),
        Boolean(cp.isCritical),
        cp.instructions || null
      ]
    );
    inserted.push(rows[0]);
  }
  return inserted;
}

async function updateInspectionPlan(client, organizationId, planId, fields) {
  const { rows } = await client.query(
    `UPDATE qm_inspection_plans
     SET plan_name = COALESCE($3::varchar, plan_name),
         inspection_stage = COALESCE($4::varchar, inspection_stage),
         product_id = CASE WHEN $5::boolean THEN $6::uuid ELSE product_id END,
         product_category_id = CASE WHEN $7::boolean THEN $8::uuid ELSE product_category_id END,
         sampling_type = COALESCE($9::varchar, sampling_type),
         sample_size_value = COALESCE($10::numeric, sample_size_value),
         aql_percent = COALESCE($11::numeric, aql_percent),
         auto_hold_on_fail = COALESCE($12::boolean, auto_hold_on_fail),
         status = COALESCE($13::varchar, status),
         notes = CASE WHEN $14::boolean THEN $15::text ELSE notes END,
         updated_by = $16::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      planId,
      fields.planName ?? null,
      fields.inspectionStage ?? null,
      fields.productId !== undefined,
      fields.productId ?? null,
      fields.productCategoryId !== undefined,
      fields.productCategoryId ?? null,
      fields.samplingType ?? null,
      fields.sampleSizeValue ?? null,
      fields.aqlPercent ?? null,
      fields.autoHoldOnFail !== undefined ? Boolean(fields.autoHoldOnFail) : null,
      fields.status ?? null,
      fields.notes !== undefined,
      fields.notes ?? null,
      fields.updatedBy ?? null
    ]
  );
  return rows[0] || null;
}

async function findPlanById(client, organizationId, planId) {
  const { rows } = await client.query(
    `SELECT p.*,
            pr.sku AS product_sku,
            pr.name AS product_name,
            pc.code AS product_category_code,
            pc.name AS product_category_name
     FROM qm_inspection_plans p
     LEFT JOIN products pr ON pr.organization_id = p.organization_id AND pr.id = p.product_id
     LEFT JOIN product_categories pc ON pc.organization_id = p.organization_id AND pc.id = p.product_category_id
     WHERE p.organization_id = $1 AND p.id = $2
     LIMIT 1`,
    [organizationId, planId]
  );
  if (!rows[0]) return null;

  const { rows: checkpoints } = await client.query(
    `SELECT c.*, u.code AS uom_code, u.name AS uom_name
     FROM qm_inspection_checkpoints c
     LEFT JOIN units_of_measure u ON u.organization_id = c.organization_id AND u.id = c.uom_id
     WHERE c.organization_id = $1 AND c.plan_id = $2
     ORDER BY c.line_no ASC`,
    [organizationId, planId]
  );

  return { ...rows[0], checkpoints };
}

async function listPlans(
  client,
  organizationId,
  { inspectionStage = null, status = null, productId = null, search = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT p.*,
            pr.sku AS product_sku,
            pr.name AS product_name,
            pc.code AS product_category_code,
            pc.name AS product_category_name,
            (SELECT COUNT(*)::int FROM qm_inspection_checkpoints c WHERE c.organization_id = p.organization_id AND c.plan_id = p.id) AS checkpoint_count
     FROM qm_inspection_plans p
     LEFT JOIN products pr ON pr.organization_id = p.organization_id AND pr.id = p.product_id
     LEFT JOIN product_categories pc ON pc.organization_id = p.organization_id AND pc.id = p.product_category_id
     WHERE p.organization_id = $1
       AND ($2::varchar IS NULL OR p.inspection_stage = $2::varchar)
       AND ($3::varchar IS NULL OR p.status = $3::varchar)
       AND ($4::uuid IS NULL OR p.product_id = $4::uuid)
       AND ($5::varchar IS NULL OR p.plan_code ILIKE $5::varchar OR p.plan_name ILIKE $5::varchar)
     ORDER BY p.created_at DESC
     LIMIT $6`,
    [organizationId, inspectionStage, status, productId, search ? `%${search}%` : null, safeLimit]
  );
  return rows;
}

async function createInspection(
  client,
  {
    organizationId,
    companyId,
    branchId = null,
    inspectionNumber,
    planId = null,
    inspectionStage,
    sourceType,
    sourceReference = null,
    sourceId = null,
    productId,
    uomId,
    locationId,
    warehouseId = null,
    lotId = null,
    batchNumber = null,
    inspectedQty,
    sampleQty,
    inspectorNotes = null,
    createdBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO qm_quality_inspections (
       organization_id, company_id, branch_id, inspection_number, plan_id,
       inspection_stage, source_type, source_reference, source_id,
       product_id, uom_id, location_id, warehouse_id, lot_id, batch_number,
       inspected_qty, sample_qty, status, disposition, inspector_notes, created_by, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'DRAFT', 'PENDING', $18, $19, $19)
     RETURNING *`,
    [
      organizationId,
      companyId,
      branchId,
      inspectionNumber,
      planId,
      inspectionStage,
      sourceType,
      sourceReference,
      sourceId,
      productId,
      uomId,
      locationId,
      warehouseId,
      lotId,
      batchNumber,
      inspectedQty,
      sampleQty,
      inspectorNotes,
      createdBy
    ]
  );
  return rows[0];
}

async function findInspectionById(client, organizationId, inspectionId) {
  const { rows } = await client.query(
    `SELECT i.*,
            p.sku AS product_sku,
            p.name AS product_name,
            u.code AS uom_code,
            l.code AS location_code,
            l.name AS location_name,
            w.code AS warehouse_code,
            wl.batch_number AS lot_batch_number,
            wl.qc_status AS lot_qc_status,
            pl.plan_code,
            pl.plan_name,
            pl.aql_percent,
            pl.auto_hold_on_fail
     FROM qm_quality_inspections i
     INNER JOIN products p ON p.organization_id = i.organization_id AND p.id = i.product_id
     INNER JOIN units_of_measure u ON u.organization_id = i.organization_id AND u.id = i.uom_id
     INNER JOIN locations l ON l.organization_id = i.organization_id AND l.id = i.location_id
     LEFT JOIN warehouses w ON w.organization_id = i.organization_id AND w.id = i.warehouse_id
     LEFT JOIN warehouse_lots wl ON wl.organization_id = i.organization_id AND wl.id = i.lot_id
     LEFT JOIN qm_inspection_plans pl ON pl.organization_id = i.organization_id AND pl.id = i.plan_id
     WHERE i.organization_id = $1 AND i.id = $2
     LIMIT 1`,
    [organizationId, inspectionId]
  );
  if (!rows[0]) return null;

  const { rows: results } = await client.query(
    `SELECT r.*
     FROM qm_inspection_results r
     WHERE r.organization_id = $1 AND r.inspection_id = $2
     ORDER BY r.line_no ASC`,
    [organizationId, inspectionId]
  );

  return { ...rows[0], results };
}

async function listInspections(
  client,
  organizationId,
  {
    status = null,
    disposition = null,
    inspectionStage = null,
    sourceType = null,
    search = null,
    limit = 100
  } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT i.*,
            p.sku AS product_sku,
            p.name AS product_name,
            u.code AS uom_code,
            l.code AS location_code,
            l.name AS location_name,
            pl.plan_code,
            pl.plan_name,
            wl.qc_status AS lot_qc_status
     FROM qm_quality_inspections i
     INNER JOIN products p ON p.organization_id = i.organization_id AND p.id = i.product_id
     INNER JOIN units_of_measure u ON u.organization_id = i.organization_id AND u.id = i.uom_id
     INNER JOIN locations l ON l.organization_id = i.organization_id AND l.id = i.location_id
     LEFT JOIN qm_inspection_plans pl ON pl.organization_id = i.organization_id AND pl.id = i.plan_id
     LEFT JOIN warehouse_lots wl ON wl.organization_id = i.organization_id AND wl.id = i.lot_id
     WHERE i.organization_id = $1
       AND ($2::varchar IS NULL OR i.status = $2::varchar)
       AND ($3::varchar IS NULL OR i.disposition = $3::varchar)
       AND ($4::varchar IS NULL OR i.inspection_stage = $4::varchar)
       AND ($5::varchar IS NULL OR i.source_type = $5::varchar)
       AND ($6::varchar IS NULL OR i.inspection_number ILIKE $6::varchar OR i.batch_number ILIKE $6::varchar OR p.sku ILIKE $6::varchar OR p.name ILIKE $6::varchar)
     ORDER BY i.created_at DESC
     LIMIT $7`,
    [
      organizationId,
      status,
      disposition,
      inspectionStage,
      sourceType,
      search ? `%${search}%` : null,
      safeLimit
    ]
  );
  return rows;
}

async function replaceInspectionResults(
  client,
  organizationId,
  inspectionId,
  rowsToInsert,
  recordedBy
) {
  await client.query(
    `DELETE FROM qm_inspection_results WHERE organization_id = $1 AND inspection_id = $2`,
    [organizationId, inspectionId]
  );

  const inserted = [];
  for (const r of rowsToInsert) {
    const { rows } = await client.query(
      `INSERT INTO qm_inspection_results (
         organization_id, inspection_id, checkpoint_id, line_no, checkpoint_code, checkpoint_name,
         check_type, is_critical, measured_value, measured_boolean, measured_grade,
         sample_unit_no, defect_count, defect_code, is_passed, evaluation_note, recorded_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       RETURNING *`,
      [
        organizationId,
        inspectionId,
        r.checkpointId || null,
        r.lineNo,
        r.checkpointCode,
        r.checkpointName,
        r.checkType,
        Boolean(r.isCritical),
        r.measuredValue ?? null,
        r.measuredBoolean ?? null,
        r.measuredGrade ?? null,
        Number(r.sampleUnitNo || 1),
        Number(r.defectCount || 0),
        r.defectCode || null,
        Boolean(r.isPassed),
        r.evaluationNote || null,
        recordedBy
      ]
    );
    inserted.push(rows[0]);
  }
  return inserted;
}

async function updateInspectionEvaluation(
  client,
  organizationId,
  inspectionId,
  { passedQty, failedQty, status, inspectorNotes = null, submittedBy = null, updatedBy = null }
) {
  const { rows } = await client.query(
    `UPDATE qm_quality_inspections
     SET passed_qty = $3::numeric,
         failed_qty = $4::numeric,
         status = $5::varchar,
         inspector_notes = COALESCE($6::text, inspector_notes),
         submitted_by = COALESCE($7::uuid, submitted_by),
         submitted_at = CASE WHEN $7::uuid IS NOT NULL THEN COALESCE(submitted_at, NOW()) ELSE submitted_at END,
         updated_by = $8::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      inspectionId,
      passedQty,
      failedQty,
      status,
      inspectorNotes,
      submittedBy,
      updatedBy
    ]
  );
  return rows[0] || null;
}

async function finalizeInspectionDisposition(
  client,
  organizationId,
  inspectionId,
  {
    status,
    disposition,
    certificateNumber = null,
    dispositionNotes = null,
    rejectionReason = null,
    approvedBy
  }
) {
  const { rows } = await client.query(
    `UPDATE qm_quality_inspections
     SET status = $3::varchar,
         disposition = $4::varchar,
         certificate_number = COALESCE($5::varchar, certificate_number),
         disposition_notes = COALESCE($6::text, disposition_notes),
         rejection_reason = COALESCE($7::text, rejection_reason),
         approved_by = $8::uuid,
         approved_at = NOW(),
         updated_by = $8::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      inspectionId,
      status,
      disposition,
      certificateNumber,
      dispositionNotes,
      rejectionReason,
      approvedBy
    ]
  );
  return rows[0] || null;
}

async function createQualityHold(
  client,
  {
    organizationId,
    companyId,
    branchId = null,
    holdNumber,
    inspectionId = null,
    productId,
    locationId,
    warehouseId = null,
    lotId = null,
    batchNumber = null,
    heldQty,
    holdType = 'QUALITY_HOLD',
    reason,
    placedBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO qm_quality_holds (
       organization_id, company_id, branch_id, hold_number, inspection_id,
       product_id, location_id, warehouse_id, lot_id, batch_number,
       held_qty, hold_type, reason, status, placed_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'ACTIVE', $14)
     RETURNING *`,
    [
      organizationId,
      companyId,
      branchId,
      holdNumber,
      inspectionId,
      productId,
      locationId,
      warehouseId,
      lotId,
      batchNumber,
      heldQty,
      holdType,
      reason,
      placedBy
    ]
  );
  return rows[0];
}

async function findHoldById(client, organizationId, holdId) {
  const { rows } = await client.query(
    `SELECT h.*,
            p.sku AS product_sku,
            p.name AS product_name,
            l.code AS location_code,
            l.name AS location_name,
            w.code AS warehouse_code,
            wl.qc_status AS lot_qc_status,
            i.inspection_number
     FROM qm_quality_holds h
     INNER JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id
     INNER JOIN locations l ON l.organization_id = h.organization_id AND l.id = h.location_id
     LEFT JOIN warehouses w ON w.organization_id = h.organization_id AND w.id = h.warehouse_id
     LEFT JOIN warehouse_lots wl ON wl.organization_id = h.organization_id AND wl.id = h.lot_id
     LEFT JOIN qm_quality_inspections i ON i.organization_id = h.organization_id AND i.id = h.inspection_id
     WHERE h.organization_id = $1 AND h.id = $2
     LIMIT 1`,
    [organizationId, holdId]
  );
  return rows[0] || null;
}

async function listQualityHolds(
  client,
  organizationId,
  { status = null, holdType = null, productId = null, search = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT h.*,
            p.sku AS product_sku,
            p.name AS product_name,
            l.code AS location_code,
            l.name AS location_name,
            wl.qc_status AS lot_qc_status,
            i.inspection_number
     FROM qm_quality_holds h
     INNER JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id
     INNER JOIN locations l ON l.organization_id = h.organization_id AND l.id = h.location_id
     LEFT JOIN warehouse_lots wl ON wl.organization_id = h.organization_id AND wl.id = h.lot_id
     LEFT JOIN qm_quality_inspections i ON i.organization_id = h.organization_id AND i.id = h.inspection_id
     WHERE h.organization_id = $1
       AND ($2::varchar IS NULL OR h.status = $2::varchar)
       AND ($3::varchar IS NULL OR h.hold_type = $3::varchar)
       AND ($4::uuid IS NULL OR h.product_id = $4::uuid)
       AND ($5::varchar IS NULL OR h.hold_number ILIKE $5::varchar OR h.batch_number ILIKE $5::varchar OR p.sku ILIKE $5::varchar OR h.reason ILIKE $5::varchar)
     ORDER BY h.placed_at DESC
     LIMIT $6`,
    [organizationId, status, holdType, productId, search ? `%${search}%` : null, safeLimit]
  );
  return rows;
}

async function resolveQualityHold(
  client,
  organizationId,
  holdId,
  { status, overrideReason = null, releaseNotes = null, resolvedBy, approvedBy = null }
) {
  const { rows } = await client.query(
    `UPDATE qm_quality_holds
     SET status = $3::varchar,
         override_reason = COALESCE($4::text, override_reason),
         release_notes = COALESCE($5::text, release_notes),
         resolved_by = $6::uuid,
         resolved_at = NOW(),
         approved_by = COALESCE($7::uuid, $6::uuid),
         approved_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, holdId, status, overrideReason, releaseNotes, resolvedBy, approvedBy]
  );
  return rows[0] || null;
}

async function createNcr(
  client,
  {
    organizationId,
    companyId,
    branchId = null,
    ncrNumber,
    inspectionId = null,
    holdId = null,
    productId,
    locationId = null,
    lotId = null,
    batchNumber = null,
    defectCategory = 'FUNCTIONAL',
    severity = 'MAJOR',
    affectedQty,
    estimatedCostPkr = '0.0000',
    currencyCode = 'PKR',
    problemStatement,
    containmentAction = null,
    requiresCapa = true,
    reportedBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO qm_nonconformance_reports (
       organization_id, company_id, branch_id, ncr_number, inspection_id, hold_id,
       product_id, location_id, lot_id, batch_number, defect_category, severity,
       affected_qty, estimated_cost_pkr, currency_code, problem_statement,
       containment_action, status, requires_capa, reported_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'OPEN', $18, $19)
     RETURNING *`,
    [
      organizationId,
      companyId,
      branchId,
      ncrNumber,
      inspectionId,
      holdId,
      productId,
      locationId,
      lotId,
      batchNumber,
      defectCategory,
      severity,
      affectedQty,
      estimatedCostPkr,
      currencyCode,
      problemStatement,
      containmentAction,
      Boolean(requiresCapa),
      reportedBy
    ]
  );
  return rows[0];
}

async function findNcrById(client, organizationId, ncrId) {
  const { rows } = await client.query(
    `SELECT n.*,
            p.sku AS product_sku,
            p.name AS product_name,
            l.code AS location_code,
            i.inspection_number,
            h.hold_number
     FROM qm_nonconformance_reports n
     INNER JOIN products p ON p.organization_id = n.organization_id AND p.id = n.product_id
     LEFT JOIN locations l ON l.organization_id = n.organization_id AND l.id = n.location_id
     LEFT JOIN qm_quality_inspections i ON i.organization_id = n.organization_id AND i.id = n.inspection_id
     LEFT JOIN qm_quality_holds h ON h.organization_id = n.organization_id AND h.id = n.hold_id
     WHERE n.organization_id = $1 AND n.id = $2
     LIMIT 1`,
    [organizationId, ncrId]
  );
  if (!rows[0]) return null;

  const capas = await listCapasByNcr(client, organizationId, ncrId);
  return { ...rows[0], capas };
}

async function listNcrs(
  client,
  organizationId,
  { status = null, severity = null, defectCategory = null, search = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT n.*,
            p.sku AS product_sku,
            p.name AS product_name,
            i.inspection_number,
            (SELECT COUNT(*)::int FROM qm_corrective_actions c WHERE c.organization_id = n.organization_id AND c.ncr_id = n.id) AS capa_count,
            (SELECT COUNT(*)::int FROM qm_corrective_actions c WHERE c.organization_id = n.organization_id AND c.ncr_id = n.id AND c.status IN ('OPEN', 'IN_PROGRESS')) AS open_capa_count
     FROM qm_nonconformance_reports n
     INNER JOIN products p ON p.organization_id = n.organization_id AND p.id = n.product_id
     LEFT JOIN qm_quality_inspections i ON i.organization_id = n.organization_id AND i.id = n.inspection_id
     WHERE n.organization_id = $1
       AND ($2::varchar IS NULL OR n.status = $2::varchar)
       AND ($3::varchar IS NULL OR n.severity = $3::varchar)
       AND ($4::varchar IS NULL OR n.defect_category = $4::varchar)
       AND ($5::varchar IS NULL OR n.ncr_number ILIKE $5::varchar OR n.batch_number ILIKE $5::varchar OR p.sku ILIKE $5::varchar OR n.problem_statement ILIKE $5::varchar)
     ORDER BY n.created_at DESC
     LIMIT $6`,
    [organizationId, status, severity, defectCategory, search ? `%${search}%` : null, safeLimit]
  );
  return rows;
}

async function updateNcr(
  client,
  organizationId,
  ncrId,
  {
    status = null,
    defectCategory = null,
    severity = null,
    rootCause = undefined,
    containmentAction = undefined,
    estimatedCostPkr = null,
    requiresCapa = null,
    investigatedBy = null,
    closedBy = null
  }
) {
  const { rows } = await client.query(
    `UPDATE qm_nonconformance_reports
     SET status = COALESCE($3::varchar, status),
         defect_category = COALESCE($4::varchar, defect_category),
         severity = COALESCE($5::varchar, severity),
         root_cause = CASE WHEN $6::boolean THEN $7::text ELSE root_cause END,
         containment_action = CASE WHEN $8::boolean THEN $9::text ELSE containment_action END,
         estimated_cost_pkr = COALESCE($10::numeric, estimated_cost_pkr),
         requires_capa = COALESCE($11::boolean, requires_capa),
         investigated_by = COALESCE($12::uuid, investigated_by),
         closed_by = CASE WHEN $3::varchar = 'CLOSED' THEN $13::uuid ELSE closed_by END,
         closed_at = CASE WHEN $3::varchar = 'CLOSED' THEN NOW() ELSE closed_at END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      ncrId,
      status,
      defectCategory,
      severity,
      rootCause !== undefined,
      rootCause ?? null,
      containmentAction !== undefined,
      containmentAction ?? null,
      estimatedCostPkr,
      requiresCapa,
      investigatedBy,
      closedBy
    ]
  );
  return rows[0] || null;
}

function normalizeCapaRow(row) {
  if (!row) return null;
  return {
    ...row,
    due_date: formatDateColumn(row.due_date)
  };
}

async function createCapa(
  client,
  {
    organizationId,
    ncrId,
    capaNumber,
    actionType = 'CORRECTIVE',
    title,
    actionPlan,
    ownerUserId = null,
    dueDate,
    effectivenessCriteria = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO qm_corrective_actions (
       organization_id, ncr_id, capa_number, action_type, title,
       action_plan, owner_user_id, due_date, effectiveness_criteria, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, 'OPEN')
     RETURNING *`,
    [
      organizationId,
      ncrId,
      capaNumber,
      actionType,
      title,
      actionPlan,
      ownerUserId,
      dueDate,
      effectivenessCriteria
    ]
  );
  return normalizeCapaRow(rows[0]);
}

async function findCapaById(client, organizationId, capaId) {
  const { rows } = await client.query(
    `SELECT c.*, n.ncr_number, n.status AS ncr_status
     FROM qm_corrective_actions c
     INNER JOIN qm_nonconformance_reports n ON n.organization_id = c.organization_id AND n.id = c.ncr_id
     WHERE c.organization_id = $1 AND c.id = $2
     LIMIT 1`,
    [organizationId, capaId]
  );
  return normalizeCapaRow(rows[0]);
}

async function listCapasByNcr(client, organizationId, ncrId) {
  const { rows } = await client.query(
    `SELECT *
     FROM qm_corrective_actions
     WHERE organization_id = $1 AND ncr_id = $2
     ORDER BY created_at ASC`,
    [organizationId, ncrId]
  );
  return rows.map(normalizeCapaRow);
}

async function listCapas(
  client,
  organizationId,
  { status = null, actionType = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT c.*, n.ncr_number, n.severity AS ncr_severity, p.sku AS product_sku, p.name AS product_name
     FROM qm_corrective_actions c
     INNER JOIN qm_nonconformance_reports n ON n.organization_id = c.organization_id AND n.id = c.ncr_id
     INNER JOIN products p ON p.organization_id = n.organization_id AND p.id = n.product_id
     WHERE c.organization_id = $1
       AND ($2::varchar IS NULL OR c.status = $2::varchar)
       AND ($3::varchar IS NULL OR c.action_type = $3::varchar)
     ORDER BY c.due_date ASC, c.created_at DESC
     LIMIT $4`,
    [organizationId, status, actionType, safeLimit]
  );
  return rows.map(normalizeCapaRow);
}

async function updateCapa(
  client,
  organizationId,
  capaId,
  { status, verificationNotes = null, actorUserId = null }
) {
  const { rows } = await client.query(
    `UPDATE qm_corrective_actions
     SET status = $3::varchar,
         verification_notes = COALESCE($4::text, verification_notes),
         verified_by = CASE WHEN $3::varchar = 'VERIFIED' THEN $5::uuid ELSE verified_by END,
         verified_at = CASE WHEN $3::varchar = 'VERIFIED' THEN NOW() ELSE verified_at END,
         closed_by = CASE WHEN $3::varchar = 'CLOSED' THEN $5::uuid ELSE closed_by END,
         closed_at = CASE WHEN $3::varchar = 'CLOSED' THEN NOW() ELSE closed_at END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, capaId, status, verificationNotes, actorUserId]
  );
  return normalizeCapaRow(rows[0]);
}

module.exports = {
  createInspectionPlan,
  replacePlanCheckpoints,
  updateInspectionPlan,
  findPlanById,
  listPlans,
  createInspection,
  findInspectionById,
  listInspections,
  replaceInspectionResults,
  updateInspectionEvaluation,
  finalizeInspectionDisposition,
  createQualityHold,
  findHoldById,
  listQualityHolds,
  resolveQualityHold,
  createNcr,
  findNcrById,
  listNcrs,
  updateNcr,
  createCapa,
  findCapaById,
  listCapasByNcr,
  listCapas,
  updateCapa
};
