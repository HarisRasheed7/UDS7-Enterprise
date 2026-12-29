'use strict';

const domain = require('../../domain');

async function listCapacityCalendars(client, organizationId, { workCenterId = null } = {}) {
  const params = [organizationId];
  let where = 'WHERE c.organization_id = $1';
  if (workCenterId) {
    params.push(workCenterId);
    where += ` AND c.work_center_id = $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT c.*, wc.work_center_code, wc.name AS work_center_name
     FROM pp_capacity_calendars c
     INNER JOIN mfg_work_centers wc
       ON wc.organization_id = c.organization_id AND wc.id = c.work_center_id
     ${where}
     ORDER BY wc.work_center_code ASC, c.calendar_date ASC NULLS LAST, c.day_of_week ASC`,
    params
  );
  return rows.map(domain.serializeCapacityCalendar);
}

async function upsertCapacityCalendar(client, organizationId, payload, createdBy = null) {
  if (payload.calendarDate) {
    const { rows } = await client.query(
      `INSERT INTO pp_capacity_calendars (
         organization_id, work_center_id, calendar_date, day_of_week,
         shift_hours, efficiency_pct, maintenance_downtime_minutes, is_working_day, notes, created_by
       )
       VALUES ($1, $2, $3::date, NULL, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (organization_id, work_center_id, calendar_date) WHERE calendar_date IS NOT NULL
       DO UPDATE SET
         shift_hours = EXCLUDED.shift_hours,
         efficiency_pct = EXCLUDED.efficiency_pct,
         maintenance_downtime_minutes = EXCLUDED.maintenance_downtime_minutes,
         is_working_day = EXCLUDED.is_working_day,
         notes = EXCLUDED.notes,
         updated_at = NOW()
       RETURNING *`,
      [
        organizationId,
        payload.workCenterId,
        payload.calendarDate,
        payload.shiftHours,
        payload.efficiencyPct,
        payload.maintenanceDowntimeMinutes,
        payload.isWorkingDay !== false,
        payload.notes || null,
        createdBy
      ]
    );
    return domain.serializeCapacityCalendar(rows[0]);
  }

  const { rows } = await client.query(
    `INSERT INTO pp_capacity_calendars (
       organization_id, work_center_id, calendar_date, day_of_week,
       shift_hours, efficiency_pct, maintenance_downtime_minutes, is_working_day, notes, created_by
     )
     VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (organization_id, work_center_id, day_of_week) WHERE calendar_date IS NULL AND day_of_week IS NOT NULL
     DO UPDATE SET
       shift_hours = EXCLUDED.shift_hours,
       efficiency_pct = EXCLUDED.efficiency_pct,
       maintenance_downtime_minutes = EXCLUDED.maintenance_downtime_minutes,
       is_working_day = EXCLUDED.is_working_day,
       notes = EXCLUDED.notes,
       updated_at = NOW()
     RETURNING *`,
    [
      organizationId,
      payload.workCenterId,
      payload.dayOfWeek,
      payload.shiftHours,
      payload.efficiencyPct,
      payload.maintenanceDowntimeMinutes,
      payload.isWorkingDay !== false,
      payload.notes || null,
      createdBy
    ]
  );
  return domain.serializeCapacityCalendar(rows[0]);
}

async function listDemandPlans(client, organizationId, { status = null } = {}) {
  const params = [organizationId];
  let where = 'WHERE d.organization_id = $1';
  if (status) {
    params.push(status);
    where += ` AND d.status = $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT d.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM pp_demand_plans d
     INNER JOIN products p ON p.organization_id = d.organization_id AND p.id = d.product_id
     INNER JOIN units_of_measure u ON u.organization_id = d.organization_id AND u.id = d.uom_id
     ${where}
     ORDER BY d.required_date ASC, d.created_at DESC
     LIMIT 200`,
    params
  );
  return rows.map(domain.serializeDemandPlan);
}

async function loadActiveDemandItemsForPlanning(
  client,
  organizationId,
  { demandPlanIds = null, horizonEnd }
) {
  const params = [organizationId, horizonEnd];
  let idClause = '';
  if (Array.isArray(demandPlanIds) && demandPlanIds.length > 0) {
    params.push(demandPlanIds);
    idClause = ` AND d.id = ANY($${params.length}::uuid[])`;
  }
  const { rows } = await client.query(
    `SELECT d.*, p.sku AS product_sku, p.standard_cost AS unit_cost
     FROM pp_demand_plans d
     INNER JOIN products p ON p.organization_id = d.organization_id AND p.id = d.product_id
     WHERE d.organization_id = $1
       AND d.status = 'ACTIVE'
       AND d.required_date <= $2::date${idClause}
     ORDER BY d.required_date ASC`,
    params
  );
  return rows.map((r) => ({
    demandPlanId: r.id,
    productId: r.product_id,
    productSku: r.product_sku,
    unitCost: r.unit_cost,
    uomId: r.uom_id,
    locationId: r.location_id,
    routingId: r.routing_id || null,
    bomRevisionId: r.bom_revision_id || null,
    requiredQty: r.required_qty,
    requiredDate: domain.formatDateColumn(r.required_date),
    priority: r.priority,
    currencyCode: r.currency_code || 'PKR'
  }));
}

async function insertDemandPlan(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO pp_demand_plans (
       organization_id, company_id, branch_id, demand_number, demand_source,
       product_id, uom_id, location_id, routing_id, bom_revision_id,
       required_qty, required_date, priority, currency_code, status, notes, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::date, $13, $14, 'ACTIVE', $15, $16)
     RETURNING id`,
    [
      organizationId,
      data.companyId || null,
      data.branchId || null,
      data.demandNumber,
      data.demandSource || 'MANUAL_FORECAST',
      data.productId,
      data.uomId,
      data.locationId,
      data.routingId || null,
      data.bomRevisionId || null,
      data.requiredQty,
      data.requiredDate,
      data.priority || 'NORMAL',
      data.currencyCode || 'PKR',
      data.notes || null,
      data.createdBy || null
    ]
  );
  const { rows: full } = await client.query(
    `SELECT d.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM pp_demand_plans d
     INNER JOIN products p ON p.organization_id = d.organization_id AND p.id = d.product_id
     INNER JOIN units_of_measure u ON u.organization_id = d.organization_id AND u.id = d.uom_id
     WHERE d.organization_id = $1 AND d.id = $2`,
    [organizationId, rows[0].id]
  );
  return domain.serializeDemandPlan(full[0]);
}

async function listProductionSchedules(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM pp_production_schedules WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [organizationId]
  );
  return rows.map((r) => domain.serializeProductionSchedule(r));
}

async function findProductionScheduleById(
  client,
  organizationId,
  scheduleId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM pp_production_schedules
     WHERE organization_id = $1 AND id = $2
     ${lockClause}
     LIMIT 1`,
    [organizationId, scheduleId]
  );
  if (!rows[0]) return null;

  const { rows: poRows } = await client.query(
    `SELECT po.*, p.sku AS product_sku, p.name AS product_name
     FROM pp_planned_orders po
     INNER JOIN products p ON p.organization_id = po.organization_id AND p.id = po.product_id
     WHERE po.organization_id = $1 AND po.schedule_id = $2
     ORDER BY po.priority_score DESC, po.scheduled_start_date ASC`,
    [organizationId, scheduleId]
  );

  const { rows: allocRows } = await client.query(
    `SELECT ca.*, wc.work_center_code
     FROM pp_capacity_allocations ca
     INNER JOIN mfg_work_centers wc ON wc.organization_id = ca.organization_id AND wc.id = ca.work_center_id
     WHERE ca.organization_id = $1 AND ca.schedule_id = $2
     ORDER BY ca.allocation_date ASC, wc.work_center_code ASC`,
    [organizationId, scheduleId]
  );

  const { rows: excRows } = await client.query(
    `SELECT ex.*, wc.work_center_code, p.sku AS product_sku
     FROM pp_planning_exceptions ex
     LEFT JOIN mfg_work_centers wc ON wc.organization_id = ex.organization_id AND wc.id = ex.work_center_id
     LEFT JOIN products p ON p.organization_id = ex.organization_id AND p.id = ex.product_id
     WHERE ex.organization_id = $1 AND ex.schedule_id = $2
     ORDER BY ex.created_at ASC`,
    [organizationId, scheduleId]
  );

  return domain.serializeProductionSchedule(rows[0], {
    plannedOrders: poRows.map(domain.serializePlannedOrder),
    capacityAllocations: allocRows.map(domain.serializeCapacityAllocation),
    exceptions: excRows.map(domain.serializePlanningException)
  });
}

async function insertProductionSchedule(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO pp_production_schedules (
       organization_id, company_id, branch_id, schedule_number, name,
       horizon_start, horizon_end, scheduling_mode, include_sales_orders,
       include_committed_mo_load, currency_code, status,
       total_planned_orders, total_bottleneck_count, total_exception_count,
       estimated_total_cost, notes, created_by, submitted_by, submitted_at, updated_by
     )
     VALUES (
       $1, $2, $3, $4, $5,
       $6::date, $7::date, $8, $9,
       $10, $11, $12::varchar,
       $13, $14, $15,
       $16, $17, $18::uuid, $19::uuid, $20::timestamptz, $18::uuid
     )
     RETURNING id`,
    [
      organizationId,
      data.companyId || null,
      data.branchId || null,
      data.scheduleNumber,
      data.name,
      data.horizonStart,
      data.horizonEnd,
      data.schedulingMode || 'FINITE_CAPACITY',
      data.includeSalesOrders !== false,
      data.includeCommittedMoLoad !== false,
      data.currencyCode || 'PKR',
      data.status || 'DRAFT',
      data.totalPlannedOrders || 0,
      data.totalBottleneckCount || 0,
      data.totalExceptionCount || 0,
      data.estimatedTotalCost || '0.0000',
      data.notes || null,
      data.createdBy || null,
      data.status === 'PENDING_APPROVAL' ? data.createdBy || null : null,
      data.status === 'PENDING_APPROVAL' ? new Date().toISOString() : null
    ]
  );
  return rows[0].id;
}

async function insertPlannedOrder(client, organizationId, scheduleId, po) {
  const { rows } = await client.query(
    `INSERT INTO pp_planned_orders (
       organization_id, schedule_id, demand_plan_id, planned_order_number,
       product_id, uom_id, location_id, routing_id, bom_revision_id,
       planned_qty, priority, priority_score, required_date,
       scheduled_start_date, scheduled_end_date, estimated_duration_minutes,
       currency_code, estimated_cost, material_readiness, shortage_details, status
     )
     VALUES (
       $1, $2, $3, $4,
       $5, $6, $7, $8, $9,
       $10, $11, $12, $13::date,
       $14::date, $15::date, $16,
       $17, $18, $19, $20::jsonb, 'PLANNED'
     )
     RETURNING id`,
    [
      organizationId,
      scheduleId,
      po.demandPlanId || null,
      po.plannedOrderNumber,
      po.productId,
      po.uomId,
      po.locationId,
      po.routingId || null,
      po.bomRevisionId || null,
      po.plannedQty,
      po.priority,
      po.priorityScore,
      po.requiredDate,
      po.scheduledStartDate,
      po.scheduledEndDate,
      po.estimatedDurationMinutes,
      po.currencyCode || 'PKR',
      po.estimatedCost || '0.0000',
      po.materialReadiness || 'AVAILABLE',
      JSON.stringify(po.shortageDetails || [])
    ]
  );
  return rows[0].id;
}

async function insertCapacityAllocation(client, organizationId, scheduleId, alloc) {
  await client.query(
    `INSERT INTO pp_capacity_allocations (
       organization_id, schedule_id, planned_order_id, source_kind,
       work_center_id, operation_seq, allocation_date,
       allocated_minutes, daily_capacity_minutes, utilization_pct, is_overloaded
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11)`,
    [
      organizationId,
      scheduleId,
      alloc.plannedOrderId || null,
      alloc.sourceKind || 'PLANNED_ORDER',
      alloc.workCenterId,
      alloc.operationSeq || 10,
      alloc.allocationDate,
      alloc.allocatedMinutes,
      alloc.dailyCapacityMinutes,
      alloc.utilizationPct,
      Boolean(alloc.isOverloaded)
    ]
  );
}

async function insertPlanningException(client, organizationId, scheduleId, exc) {
  await client.query(
    `INSERT INTO pp_planning_exceptions (
       organization_id, schedule_id, planned_order_id, work_center_id, product_id,
       exception_type, severity, resolution_status, exception_date, message, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'OPEN', $8::date, $9, $10::jsonb)`,
    [
      organizationId,
      scheduleId,
      exc.plannedOrderId || null,
      exc.workCenterId || null,
      exc.productId || null,
      exc.exceptionType,
      exc.severity || 'WARNING',
      exc.exceptionDate || null,
      exc.message,
      JSON.stringify(exc.metadata || {})
    ]
  );
}

async function deleteUnreleasedScheduleArtifacts(client, organizationId, scheduleId) {
  // Never deletes RELEASED planned orders!
  await client.query(
    `DELETE FROM pp_capacity_allocations WHERE organization_id = $1 AND schedule_id = $2`,
    [organizationId, scheduleId]
  );
  await client.query(
    `DELETE FROM pp_planning_exceptions WHERE organization_id = $1 AND schedule_id = $2`,
    [organizationId, scheduleId]
  );
  await client.query(
    `DELETE FROM pp_planned_orders
     WHERE organization_id = $1 AND schedule_id = $2 AND status <> 'RELEASED'`,
    [organizationId, scheduleId]
  );
}

async function updateScheduleSummaryAndStatus(client, organizationId, scheduleId, updates) {
  await client.query(
    `UPDATE pp_production_schedules
     SET status = COALESCE($3::varchar, status),
         total_planned_orders = COALESCE($4::integer, total_planned_orders),
         total_bottleneck_count = COALESCE($5::integer, total_bottleneck_count),
         total_exception_count = COALESCE($6::integer, total_exception_count),
         estimated_total_cost = COALESCE($7::numeric, estimated_total_cost),
         rejection_reason = COALESCE($8::text, rejection_reason),
         submitted_by = COALESCE($9::uuid, submitted_by),
         submitted_at = COALESCE($10::timestamptz, submitted_at),
         approved_by = COALESCE($11::uuid, approved_by),
         approved_at = COALESCE($12::timestamptz, approved_at),
         updated_by = $13::uuid,
         version = version + 1,
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      scheduleId,
      updates.status || null,
      updates.totalPlannedOrders ?? null,
      updates.totalBottleneckCount ?? null,
      updates.totalExceptionCount ?? null,
      updates.estimatedTotalCost ?? null,
      updates.rejectionReason || null,
      updates.submittedBy || null,
      updates.submittedAt || null,
      updates.approvedBy || null,
      updates.approvedAt || null,
      updates.updatedBy || null
    ]
  );
}

async function findPlannedOrderById(
  client,
  organizationId,
  plannedOrderId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? 'FOR UPDATE OF po' : '';
  const { rows } = await client.query(
    `SELECT po.*, p.sku AS product_sku, p.name AS product_name
     FROM pp_planned_orders po
     INNER JOIN products p ON p.organization_id = po.organization_id AND p.id = po.product_id
     WHERE po.organization_id = $1 AND po.id = $2
     ${lockClause}
     LIMIT 1`,
    [organizationId, plannedOrderId]
  );
  return rows[0] ? domain.serializePlannedOrder(rows[0]) : null;
}

async function updatePlannedOrderReschedule(
  client,
  organizationId,
  plannedOrderId,
  { scheduledStartDate, scheduledEndDate, priority, notes }
) {
  await client.query(
    `UPDATE pp_planned_orders
     SET scheduled_start_date = $3::date,
         scheduled_end_date = $4::date,
         priority = COALESCE($5::varchar, priority),
         priority_score = COALESCE($6::integer, priority_score),
         notes = COALESCE($7::text, notes),
         status = 'RESCHEDULED',
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      plannedOrderId,
      scheduledStartDate,
      scheduledEndDate || scheduledStartDate,
      priority || null,
      priority ? domain.PRIORITY_SCORES[priority] : null,
      notes || null
    ]
  );
}

async function markPlannedOrderReleased(
  client,
  organizationId,
  plannedOrderId,
  { productionOrderId, moNumber, releasedBy }
) {
  await client.query(
    `UPDATE pp_planned_orders
     SET status = 'RELEASED',
         released_production_order_id = $3,
         released_mo_number = $4,
         released_by = $5,
         released_at = NOW(),
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, plannedOrderId, productionOrderId, moNumber, releasedBy || null]
  );
}

module.exports = {
  listCapacityCalendars,
  upsertCapacityCalendar,
  listDemandPlans,
  loadActiveDemandItemsForPlanning,
  insertDemandPlan,
  listProductionSchedules,
  findProductionScheduleById,
  insertProductionSchedule,
  insertPlannedOrder,
  insertCapacityAllocation,
  insertPlanningException,
  deleteUnreleasedScheduleArtifacts,
  updateScheduleSummaryAndStatus,
  findPlannedOrderById,
  updatePlannedOrderReschedule,
  markPlannedOrderReleased
};
