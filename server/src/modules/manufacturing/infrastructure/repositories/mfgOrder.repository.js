'use strict';

const domain = require('../../domain');

async function findBalancesForProductsInLocation(client, organizationId, locationId, productIds) {
  if (!productIds || productIds.length === 0) return new Map();
  const { rows } = await client.query(
    `SELECT product_id,
            COALESCE(SUM(on_hand_qty), 0)::numeric(20, 4) AS on_hand_qty,
            COALESCE(SUM(reserved_qty), 0)::numeric(20, 4) AS reserved_qty,
            COALESCE(MAX(valuation_cost), 0)::numeric(20, 4) AS valuation_cost
     FROM inventory_stock_balances
     WHERE organization_id = $1 AND location_id = $2 AND product_id = ANY($3::uuid[])
     GROUP BY product_id`,
    [organizationId, locationId, productIds]
  );
  const map = new Map();
  for (const r of rows) {
    map.set(r.product_id, {
      onHandQty: r.on_hand_qty,
      reservedQty: r.reserved_qty,
      valuationCost: r.valuation_cost
    });
  }
  return map;
}

async function listProductionOrders(client, organizationId, { status = null } = {}) {
  const params = [organizationId];
  let where = 'WHERE o.organization_id = $1';
  if (status) {
    params.push(status);
    where += ` AND o.status = $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT o.*, p.sku AS product_sku, p.name AS product_name
     FROM mfg_production_orders o
     INNER JOIN products p ON p.organization_id = o.organization_id AND p.id = o.product_id
     ${where}
     ORDER BY o.created_at DESC
     LIMIT 100`,
    params
  );
  return rows.map((r) => domain.serializeProductionOrder(r));
}

async function findProductionOrderById(
  client,
  organizationId,
  orderId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? 'FOR UPDATE OF o' : '';
  const { rows } = await client.query(
    `SELECT o.*, p.sku AS product_sku, p.name AS product_name
     FROM mfg_production_orders o
     INNER JOIN products p ON p.organization_id = o.organization_id AND p.id = o.product_id
     WHERE o.organization_id = $1 AND o.id = $2
     ${lockClause}
     LIMIT 1`,
    [organizationId, orderId]
  );
  if (!rows[0]) return null;

  const { rows: matRows } = await client.query(
    `SELECT ml.*, cp.sku AS component_sku, cp.name AS component_name,
            sp.sku AS substitution_sku, sp.name AS substitution_name,
            u.code AS uom_code
     FROM mfg_order_material_lines ml
     INNER JOIN products cp ON cp.organization_id = ml.organization_id AND cp.id = ml.component_product_id
     LEFT JOIN products sp ON sp.organization_id = ml.organization_id AND sp.id = ml.substitution_product_id
     INNER JOIN units_of_measure u ON u.organization_id = ml.organization_id AND u.id = ml.uom_id
     WHERE ml.organization_id = $1 AND ml.production_order_id = $2
     ORDER BY ml.line_number ASC`,
    [organizationId, orderId]
  );

  const { rows: opRows } = await client.query(
    `SELECT op.*, wc.work_center_code, wc.name AS work_center_name
     FROM mfg_order_operations op
     INNER JOIN mfg_work_centers wc ON wc.organization_id = op.organization_id AND wc.id = op.work_center_id
     WHERE op.organization_id = $1 AND op.production_order_id = $2
     ORDER BY op.operation_seq ASC`,
    [organizationId, orderId]
  );

  const { rows: outRows } = await client.query(
    `SELECT outp.*, p.sku AS product_sku, p.name AS product_name
     FROM mfg_order_outputs outp
     INNER JOIN products p ON p.organization_id = outp.organization_id AND p.id = outp.product_id
     WHERE outp.organization_id = $1 AND outp.production_order_id = $2
     ORDER BY outp.posted_at ASC`,
    [organizationId, orderId]
  );

  const { rows: rewRows } = await client.query(
    `SELECT * FROM mfg_order_rework_requests
     WHERE organization_id = $1 AND production_order_id = $2
     ORDER BY created_at ASC`,
    [organizationId, orderId]
  );

  return domain.serializeProductionOrder(rows[0], {
    materials: matRows,
    operations: opRows,
    outputs: outRows,
    reworks: rewRows
  });
}

async function insertProductionOrder(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO mfg_production_orders (
       organization_id, company_id, branch_id, mo_number, product_id, routing_id,
       bom_header_id, bom_revision_id, bom_revision_snapshot,
       source_warehouse_id, source_location_id, destination_warehouse_id, destination_location_id,
       uom_id, planned_qty, priority, planned_start_date, planned_end_date, status,
       currency_code, estimated_material_cost, mrp_suggestion_id, notes, submitted_by, created_by, updated_by
     )
     VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9::jsonb,
       $10, $11, $12, $13,
       $14, $15, $16, $17, $18, $19::varchar,
       $20, $21, $22, $23, $24::uuid, $25::uuid, $25::uuid
     )
     RETURNING id`,
    [
      organizationId,
      data.companyId || null,
      data.branchId || null,
      data.moNumber,
      data.productId,
      data.routingId || null,
      data.bomHeaderId || null,
      data.bomRevisionId || null,
      data.bomRevisionSnapshot ? JSON.stringify(data.bomRevisionSnapshot) : null,
      data.sourceWarehouseId || null,
      data.sourceLocationId,
      data.destinationWarehouseId || null,
      data.destinationLocationId,
      data.uomId,
      data.plannedQty,
      data.priority || 'NORMAL',
      data.plannedStartDate || null,
      data.plannedEndDate || null,
      data.status || 'DRAFT',
      data.currencyCode || 'PKR',
      data.estimatedMaterialCost || '0.0000',
      data.mrpSuggestionId || null,
      data.notes || null,
      data.status === 'PENDING_APPROVAL' ? data.createdBy || null : null,
      data.createdBy || null
    ]
  );
  return rows[0].id;
}

async function insertOrderMaterialLine(client, organizationId, productionOrderId, line) {
  await client.query(
    `INSERT INTO mfg_order_material_lines (
       organization_id, production_order_id, line_number, component_product_id, uom_id,
       planned_qty, unit_cost, total_cost, status, notes
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      organizationId,
      productionOrderId,
      line.lineNumber,
      line.componentProductId,
      line.uomId,
      line.plannedQty,
      line.unitCost || '0.0000',
      line.totalCost || '0.0000',
      line.status || 'PLANNED',
      line.notes || null
    ]
  );
}

async function insertOrderOperation(client, organizationId, productionOrderId, op) {
  await client.query(
    `INSERT INTO mfg_order_operations (
       organization_id, production_order_id, operation_seq, operation_name, work_center_id,
       planned_setup_minutes, planned_run_minutes, hourly_rate, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING')`,
    [
      organizationId,
      productionOrderId,
      op.operationSeq,
      op.operationName,
      op.workCenterId,
      op.plannedSetupMinutes || 0,
      op.plannedRunMinutes || '0.0000',
      op.hourlyRate || '0.0000'
    ]
  );
}

async function updateOrderStatusAndMeta(client, organizationId, orderId, updates) {
  await client.query(
    `UPDATE mfg_production_orders
     SET status = COALESCE($3::varchar, status),
         rejection_reason = COALESCE($4::text, rejection_reason),
         cancellation_reason = COALESCE($5::text, cancellation_reason),
         submitted_by = COALESCE($6::uuid, submitted_by),
         approved_by = COALESCE($7::uuid, approved_by),
         approved_at = COALESCE($8::timestamptz, approved_at),
         released_by = COALESCE($9::uuid, released_by),
         released_at = COALESCE($10::timestamptz, released_at),
         closed_by = COALESCE($11::uuid, closed_by),
         closed_at = COALESCE($12::timestamptz, closed_at),
         cancelled_by = COALESCE($13::uuid, cancelled_by),
         cancelled_at = COALESCE($14::timestamptz, cancelled_at),
         actual_start_at = COALESCE($15::timestamptz, actual_start_at),
         actual_completed_at = COALESCE($16::timestamptz, actual_completed_at),
         updated_by = $17::uuid,
         version = version + 1,
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      orderId,
      updates.status || null,
      updates.rejectionReason || null,
      updates.cancellationReason || null,
      updates.submittedBy || null,
      updates.approvedBy || null,
      updates.approvedAt || null,
      updates.releasedBy || null,
      updates.releasedAt || null,
      updates.closedBy || null,
      updates.closedAt || null,
      updates.cancelledBy || null,
      updates.cancelledAt || null,
      updates.actualStartAt || null,
      updates.actualCompletedAt || null,
      updates.updatedBy || null
    ]
  );
}

async function updateMaterialLineSubstitution(
  client,
  organizationId,
  orderId,
  materialLineId,
  { substitutionProductId, reason }
) {
  await client.query(
    `UPDATE mfg_order_material_lines
     SET substitution_product_id = $4,
         substitution_reason = $5,
         updated_at = NOW()
     WHERE organization_id = $1 AND production_order_id = $2 AND id = $3`,
    [organizationId, orderId, materialLineId, substitutionProductId, reason]
  );
}

async function updateMaterialLineReservation(
  client,
  organizationId,
  materialLineId,
  { reservedQty, shortageQty, inventoryReservationId, unitCost, totalCost, status }
) {
  await client.query(
    `UPDATE mfg_order_material_lines
     SET reserved_qty = $3,
         shortage_qty = $4,
         inventory_reservation_id = COALESCE($5::uuid, inventory_reservation_id),
         unit_cost = COALESCE($6::numeric, unit_cost),
         total_cost = COALESCE($7::numeric, total_cost),
         status = $8::varchar,
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      materialLineId,
      reservedQty,
      shortageQty,
      inventoryReservationId || null,
      unitCost || null,
      totalCost || null,
      status
    ]
  );
}

async function updateMaterialLineIssued(
  client,
  organizationId,
  materialLineId,
  { issuedQty, consumedQty, returnedQty = null, unitCost, totalCost, status }
) {
  await client.query(
    `UPDATE mfg_order_material_lines
     SET issued_qty = $3,
         consumed_qty = $4,
         returned_qty = COALESCE($5::numeric, returned_qty),
         unit_cost = $6,
         total_cost = $7,
         status = $8::varchar,
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      materialLineId,
      issuedQty,
      consumedQty,
      returnedQty,
      unitCost,
      totalCost,
      status
    ]
  );
}

async function incrementOrderFinancials(
  client,
  organizationId,
  orderId,
  {
    addedMaterialCost = '0.0000',
    addedOverheadCost = '0.0000',
    addedScrapCost = '0.0000',
    addedCompletedQty = '0.0000',
    addedScrapQty = '0.0000',
    glIssueJournalId = null,
    glCompletionJournalId = null,
    updatedBy = null
  }
) {
  await client.query(
    `UPDATE mfg_production_orders
     SET actual_material_cost = GREATEST(0, actual_material_cost + $3::numeric),
         actual_overhead_cost = GREATEST(0, actual_overhead_cost + $4::numeric),
         total_wip_cost = GREATEST(0, actual_material_cost + $3::numeric + actual_overhead_cost + $4::numeric),
         scrap_cost = GREATEST(0, scrap_cost + $5::numeric),
         completed_qty = GREATEST(0, completed_qty + $6::numeric),
         scrap_qty = GREATEST(0, scrap_qty + $7::numeric),
         gl_issue_journal_id = COALESCE($8::uuid, gl_issue_journal_id),
         gl_completion_journal_id = COALESCE($9::uuid, gl_completion_journal_id),
         updated_by = $10::uuid,
         version = version + 1,
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      orderId,
      addedMaterialCost,
      addedOverheadCost,
      addedScrapCost,
      addedCompletedQty,
      addedScrapQty,
      glIssueJournalId || null,
      glCompletionJournalId || null,
      updatedBy || null
    ]
  );
}

async function updateOrderOperationCompleted(
  client,
  organizationId,
  operationId,
  { actualMinutes, processedQty, scrapQty, absorbedOverheadCost, status, completedBy, notes }
) {
  await client.query(
    `UPDATE mfg_order_operations
     SET actual_minutes = $3,
         processed_qty = $4,
         scrap_qty = $5,
         absorbed_overhead_cost = $6,
         status = $7::varchar,
         completed_by = $8::uuid,
         completed_at = NOW(),
         notes = COALESCE($9::text, notes),
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      operationId,
      actualMinutes,
      processedQty,
      scrapQty,
      absorbedOverheadCost,
      status,
      completedBy,
      notes || null
    ]
  );
}

async function insertOrderOutput(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO mfg_order_outputs (
       organization_id, production_order_id, output_number, output_type, product_id,
       uom_id, destination_location_id, quantity, wastage_qty, unit_cost, total_cost,
       inventory_transaction_id, notes, posted_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING *`,
    [
      organizationId,
      data.productionOrderId,
      data.outputNumber,
      data.outputType,
      data.productId,
      data.uomId,
      data.destinationLocationId,
      data.quantity,
      data.wastageQty || '0.0000',
      data.unitCost || '0.0000',
      data.totalCost || '0.0000',
      data.inventoryTransactionId || null,
      data.notes || null,
      data.postedBy || null
    ]
  );
  return domain.serializeOrderOutput(rows[0]);
}

async function insertReworkRequest(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO mfg_order_rework_requests (
       organization_id, production_order_id, operation_id, rework_number,
       rework_qty, added_overhead_cost, reason, status, requested_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'OPEN', $8)
     RETURNING *`,
    [
      organizationId,
      data.productionOrderId,
      data.operationId || null,
      data.reworkNumber,
      data.reworkQty,
      data.addedOverheadCost || '0.0000',
      data.reason,
      data.requestedBy || null
    ]
  );
  return domain.serializeReworkRequest(rows[0]);
}

module.exports = {
  findBalancesForProductsInLocation,
  listProductionOrders,
  findProductionOrderById,
  insertProductionOrder,
  insertOrderMaterialLine,
  insertOrderOperation,
  updateOrderStatusAndMeta,
  updateMaterialLineSubstitution,
  updateMaterialLineReservation,
  updateMaterialLineIssued,
  incrementOrderFinancials,
  updateOrderOperationCompleted,
  insertOrderOutput,
  insertReworkRequest
};
