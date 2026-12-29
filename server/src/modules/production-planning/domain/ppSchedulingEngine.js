'use strict';

const { formatMoney, formatQuantity, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ConflictError, ForbiddenError } = require('../../../utils/errors');

const PRIORITY_SCORES = Object.freeze({
  URGENT: 100,
  HIGH: 75,
  NORMAL: 50,
  LOW: 25
});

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

function addDaysIso(dateIso, delta) {
  const dt = new Date(`${dateIso}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function enumerateDateRange(startIso, endIso) {
  const dates = [];
  let cursor = startIso;
  let guard = 0;
  while (cursor <= endIso && guard < 400) {
    dates.push(cursor);
    cursor = addDaysIso(cursor, 1);
    guard += 1;
  }
  return dates;
}

function assertVersionMatch(currentVersion, expectedVersion, entityName = 'schedule') {
  if (expectedVersion !== undefined && expectedVersion !== null) {
    if (Number(expectedVersion) !== Number(currentVersion)) {
      throw new ConflictError(
        `Stale version for ${entityName}: expected ${expectedVersion}, current ${currentVersion}.`
      );
    }
  }
}

function assertValidScheduleTransition(currentStatus, targetStatus) {
  const allowed = {
    DRAFT: ['PENDING_APPROVAL', 'APPROVED', 'SUPERSEDED'],
    PENDING_APPROVAL: ['APPROVED', 'DRAFT', 'SUPERSEDED'],
    APPROVED: ['PARTIALLY_RELEASED', 'RELEASED', 'SUPERSEDED'],
    PARTIALLY_RELEASED: ['RELEASED', 'SUPERSEDED'],
    RELEASED: ['SUPERSEDED'],
    SUPERSEDED: []
  };
  const validTargets = allowed[currentStatus] || [];
  if (!validTargets.includes(targetStatus)) {
    throw new BusinessRuleError(
      `Invalid schedule transition from ${currentStatus} to ${targetStatus}.`
    );
  }
}

function assertScheduleApprovalSoD(schedule, actorUserId) {
  if (!actorUserId) return;
  if (schedule.createdBy && schedule.createdBy === actorUserId) {
    throw new ForbiddenError(
      `Maker-Checker SoD violation: creator of schedule "${schedule.scheduleNumber}" cannot self-approve baseline.`
    );
  }
}

function assertPlannedOrderReschedulable(plannedOrder) {
  if (!plannedOrder) {
    throw new BusinessRuleError('Planned order was not found.');
  }
  if (plannedOrder.status === 'RELEASED') {
    throw new BusinessRuleError(
      `Planned order "${plannedOrder.plannedOrderNumber}" is already RELEASED as MO "${plannedOrder.releasedMoNumber || ''}" and cannot be overwritten or rescheduled.`
    );
  }
  if (plannedOrder.status === 'CANCELLED') {
    throw new BusinessRuleError(
      `Cancelled planned order "${plannedOrder.plannedOrderNumber}" cannot be rescheduled.`
    );
  }
}

function computeWorkCenterDailyCapacity({
  workCenter,
  dateIso,
  calendarOverrides = new Map(),
  dowCalendars = new Map()
}) {
  const dateKey = `${workCenter.id}|${dateIso}`;
  const dow = new Date(`${dateIso}T00:00:00.000Z`).getUTCDay();
  const dowKey = `${workCenter.id}|${dow}`;

  const cal = calendarOverrides.get(dateKey) || dowCalendars.get(dowKey) || null;
  if (cal && cal.isWorkingDay === false) {
    return toDecimal('0');
  }

  const shiftHours = cal
    ? toDecimal(cal.shiftHours)
    : toDecimal(workCenter.shiftHoursPerDay || '8');
  const effPct = cal ? toDecimal(cal.efficiencyPct || '100') : toDecimal('100');
  const maintMins = cal ? toDecimal(cal.maintenanceDowntimeMinutes || '0') : toDecimal('0');
  const units = toDecimal(workCenter.capacityUnits || '1');

  const grossMins = shiftHours.times(60).times(units).times(effPct.div(100));
  const netMins = grossMins.minus(maintMins);
  return netMins.gt(0) ? netMins : toDecimal('0');
}

/**
 * Pure deterministic finite-capacity production scheduler.
 * Considers committed MO loads first, schedules prioritized demand items forward across
 * working-center calendars, detects bottlenecks (>=85% or overflow) & material shortages,
 * and produces non-mutating planned orders + capacity allocations + exception records.
 */
function runFiniteCapacityScheduler({
  horizonStart,
  horizonEnd,
  schedulingMode = 'FINITE_CAPACITY',
  demandItems = [],
  committedMoLoads = [],
  workCentersById = new Map(),
  routingsByProductId = new Map(),
  calendarOverrides = new Map(),
  dowCalendars = new Map(),
  balancesByProduct = new Map(),
  bomComponentsByRevisionId = new Map()
}) {
  const dates = enumerateDateRange(horizonStart, horizonEnd);
  if (dates.length === 0) {
    throw new BusinessRuleError('Scheduling horizon must include at least one day.');
  }

  const dailyUsedMins = new Map(); // `${wcId}|${date}` -> Decimal
  const dailyCapMins = new Map(); // `${wcId}|${date}` -> Decimal
  const allocations = [];
  const exceptions = [];
  const bottleneckSet = new Set();

  function getCap(wcId, dateIso) {
    const k = `${wcId}|${dateIso}`;
    if (!dailyCapMins.has(k)) {
      const wc = workCentersById.get(wcId);
      dailyCapMins.set(
        k,
        wc
          ? computeWorkCenterDailyCapacity({
              workCenter: wc,
              dateIso,
              calendarOverrides,
              dowCalendars
            })
          : toDecimal('0')
      );
    }
    return dailyCapMins.get(k);
  }

  function getUsed(wcId, dateIso) {
    return dailyUsedMins.get(`${wcId}|${dateIso}`) || toDecimal('0');
  }

  // 1. Reserve immutable baseline load from already committed RELEASED / IN_PROGRESS MOs
  for (const load of committedMoLoads) {
    const targetDate =
      load.targetDate && load.targetDate >= horizonStart && load.targetDate <= horizonEnd
        ? load.targetDate
        : horizonStart;
    const minsDec = toDecimal(load.remainingMinutes || '0');
    if (minsDec.lte(0) || !workCentersById.has(load.workCenterId)) continue;

    const cap = getCap(load.workCenterId, targetDate);
    const nextUsed = getUsed(load.workCenterId, targetDate).plus(minsDec);
    dailyUsedMins.set(`${load.workCenterId}|${targetDate}`, nextUsed);

    const utilPct = cap.gt(0) ? nextUsed.div(cap).times(100) : toDecimal('100');
    const isOver = cap.eq(0) || nextUsed.gt(cap);
    if (isOver) bottleneckSet.add(`${load.workCenterId}|${targetDate}`);

    allocations.push({
      sourceKind: 'COMMITTED_MO',
      plannedOrderIndex: null,
      workCenterId: load.workCenterId,
      operationSeq: load.operationSeq || 10,
      allocationDate: targetDate,
      allocatedMinutes: minsDec.toFixed(4),
      dailyCapacityMinutes: cap.toFixed(4),
      utilizationPct: utilPct.toFixed(2),
      isOverloaded: isOver
    });
  }

  // 2. Sort un-released demands by Priority DESC then RequiredDate ASC
  const sortedDemand = [...demandItems].sort((a, b) => {
    const sa = PRIORITY_SCORES[a.priority] || 50;
    const sb = PRIORITY_SCORES[b.priority] || 50;
    if (sb !== sa) return sb - sa;
    return String(a.requiredDate).localeCompare(String(b.requiredDate));
  });

  // Track simulated remaining stock across prioritized demands (planning only — zero DB stock write!)
  const simulatedAvailByProduct = new Map();
  for (const [pid, bal] of balancesByProduct.entries()) {
    const avail = toDecimal(bal.onHandQty || '0').minus(toDecimal(bal.reservedQty || '0'));
    simulatedAvailByProduct.set(pid, avail.gt(0) ? avail : toDecimal('0'));
  }

  const plannedOrders = [];
  let estimatedTotalCostDec = toDecimal('0');

  for (let idx = 0; idx < sortedDemand.length; idx += 1) {
    const d = sortedDemand[idx];
    const plannedOrderIndex = idx;
    const qtyDec = toDecimal(d.requiredQty);
    const routing = routingsByProductId.get(d.productId) || null;
    const ops =
      routing && Array.isArray(routing.operations) && routing.operations.length > 0
        ? routing.operations
        : [];

    // Material readiness evaluation
    const bomComps = d.bomRevisionId ? bomComponentsByRevisionId.get(d.bomRevisionId) || [] : [];
    let materialReadiness = 'AVAILABLE';
    const shortageDetails = [];
    let itemCostDec = toDecimal('0');

    for (const comp of bomComps) {
      const reqCompQty = toDecimal(comp.quantityPerBase || '0').times(qtyDec);
      const availNow = simulatedAvailByProduct.get(comp.componentProductId) || toDecimal('0');
      if (availNow.lt(reqCompQty)) {
        materialReadiness = 'SHORTAGE';
        const shortQty = reqCompQty.minus(availNow);
        shortageDetails.push({
          componentProductId: comp.componentProductId,
          componentSku: comp.componentSku || null,
          requiredQty: formatQuantity(reqCompQty),
          availableQty: formatQuantity(availNow),
          shortageQty: formatQuantity(shortQty)
        });
        exceptions.push({
          plannedOrderIndex,
          workCenterId: null,
          productId: comp.componentProductId,
          exceptionType: 'MATERIAL_SHORTAGE',
          severity: 'CRITICAL',
          exceptionDate: d.requiredDate,
          message: `Material shortage for ${comp.componentSku || comp.componentProductId}: need ${formatQuantity(reqCompQty)}, available ${formatQuantity(availNow)}.`
        });
        simulatedAvailByProduct.set(comp.componentProductId, toDecimal('0'));
      } else {
        simulatedAvailByProduct.set(comp.componentProductId, availNow.minus(reqCompQty));
      }
      itemCostDec = itemCostDec.plus(reqCompQty.times(toDecimal(comp.unitCost || '0')));
    }

    if (itemCostDec.eq(0) && d.unitCost) {
      itemCostDec = qtyDec.times(toDecimal(d.unitCost));
    }

    // Operation / Work-center scheduling
    let schedStart = null;
    let schedEnd = null;
    let totalDurationDec = toDecimal('0');
    let dayCursorIdx = 0;

    for (const op of ops) {
      const wc = workCentersById.get(op.workCenterId);
      const setupMins = toDecimal(op.setupMinutes || '0');
      const runMins = toDecimal(op.runMinutesPerUnit || '1').times(qtyDec);
      let remainingOpMins = setupMins.plus(runMins);
      totalDurationDec = totalDurationDec.plus(remainingOpMins);

      if (wc && wc.hourlyRate) {
        itemCostDec = itemCostDec.plus(remainingOpMins.div(60).times(toDecimal(wc.hourlyRate)));
      }

      if (schedulingMode === 'INFINITE_CAPACITY') {
        const targetDate = dates[Math.min(dayCursorIdx, dates.length - 1)];
        const cap = getCap(op.workCenterId, targetDate);
        const nextUsed = getUsed(op.workCenterId, targetDate).plus(remainingOpMins);
        dailyUsedMins.set(`${op.workCenterId}|${targetDate}`, nextUsed);
        const utilPct = cap.gt(0) ? nextUsed.div(cap).times(100) : toDecimal('100');
        const isOver = cap.eq(0) || nextUsed.gt(cap);
        if (isOver || utilPct.gte(85)) {
          bottleneckSet.add(`${op.workCenterId}|${targetDate}`);
          exceptions.push({
            plannedOrderIndex,
            workCenterId: op.workCenterId,
            productId: d.productId,
            exceptionType: 'BOTTLENECK_OVERLOAD',
            severity: isOver ? 'CRITICAL' : 'WARNING',
            exceptionDate: targetDate,
            message: `Work center "${wc?.workCenterCode || op.workCenterId}" load at ${utilPct.toFixed(1)}% on ${targetDate}.`
          });
        }
        allocations.push({
          sourceKind: 'PLANNED_ORDER',
          plannedOrderIndex,
          workCenterId: op.workCenterId,
          operationSeq: op.operationSeq,
          allocationDate: targetDate,
          allocatedMinutes: remainingOpMins.toFixed(4),
          dailyCapacityMinutes: cap.toFixed(4),
          utilizationPct: utilPct.toFixed(2),
          isOverloaded: isOver
        });
        if (!schedStart || targetDate < schedStart) schedStart = targetDate;
        if (!schedEnd || targetDate > schedEnd) schedEnd = targetDate;
      } else {
        // FINITE_CAPACITY: spread forward across working days without exceeding capacity until horizon ends
        while (remainingOpMins.gt(0) && dayCursorIdx < dates.length) {
          const dayIso = dates[dayCursorIdx];
          const cap = getCap(op.workCenterId, dayIso);
          const used = getUsed(op.workCenterId, dayIso);
          const free = cap.minus(used);

          if (free.gt(0)) {
            const take = remainingOpMins.lte(free) ? remainingOpMins : free;
            const nextUsed = used.plus(take);
            dailyUsedMins.set(`${op.workCenterId}|${dayIso}`, nextUsed);
            remainingOpMins = remainingOpMins.minus(take);

            const utilPct = cap.gt(0) ? nextUsed.div(cap).times(100) : toDecimal('100');
            if (utilPct.gte(85)) {
              bottleneckSet.add(`${op.workCenterId}|${dayIso}`);
              exceptions.push({
                plannedOrderIndex,
                workCenterId: op.workCenterId,
                productId: d.productId,
                exceptionType: 'BOTTLENECK_OVERLOAD',
                severity: utilPct.gte(100) ? 'WARNING' : 'INFO',
                exceptionDate: dayIso,
                message: `Finite schedule reached ${utilPct.toFixed(1)}% utilization at "${wc?.workCenterCode || op.workCenterId}" on ${dayIso}.`
              });
            }

            allocations.push({
              sourceKind: 'PLANNED_ORDER',
              plannedOrderIndex,
              workCenterId: op.workCenterId,
              operationSeq: op.operationSeq,
              allocationDate: dayIso,
              allocatedMinutes: take.toFixed(4),
              dailyCapacityMinutes: cap.toFixed(4),
              utilizationPct: utilPct.toFixed(2),
              isOverloaded: false
            });

            if (!schedStart || dayIso < schedStart) schedStart = dayIso;
            if (!schedEnd || dayIso > schedEnd) schedEnd = dayIso;
            if (remainingOpMins.gt(0)) {
              dayCursorIdx += 1;
            }
          } else {
            dayCursorIdx += 1;
          }
        }

        if (remainingOpMins.gt(0)) {
          // Horizon exhausted: log bottleneck capacity exception cleanly
          const lastDay = dates[dates.length - 1];
          bottleneckSet.add(`${op.workCenterId}|${lastDay}`);
          exceptions.push({
            plannedOrderIndex,
            workCenterId: op.workCenterId,
            productId: d.productId,
            exceptionType: 'CAPACITY_UNAVAILABLE',
            severity: 'CRITICAL',
            exceptionDate: lastDay,
            message: `Insufficient finite capacity within ${horizonStart}..${horizonEnd} for ${d.productSku || d.productId}: ${remainingOpMins.toFixed(1)} min unscheduled.`
          });
          if (!schedStart) schedStart = lastDay;
          schedEnd = lastDay;
        }
      }
    }

    const effectiveStart = schedStart || horizonStart;
    const effectiveEnd = schedEnd || effectiveStart;

    if (effectiveEnd > d.requiredDate) {
      exceptions.push({
        plannedOrderIndex,
        workCenterId: null,
        productId: d.productId,
        exceptionType: 'PAST_DUE_DEMAND',
        severity: 'WARNING',
        exceptionDate: effectiveEnd,
        message: `Scheduled completion (${effectiveEnd}) exceeds required date (${d.requiredDate}) for ${d.productSku || d.productId}.`
      });
    }

    const roundedCost = formatMoney(itemCostDec);
    estimatedTotalCostDec = estimatedTotalCostDec.plus(toDecimal(roundedCost));

    plannedOrders.push({
      demandPlanId: d.demandPlanId || null,
      productId: d.productId,
      productSku: d.productSku || null,
      uomId: d.uomId,
      locationId: d.locationId,
      routingId: routing?.id || d.routingId || null,
      bomRevisionId: d.bomRevisionId || null,
      plannedQty: formatQuantity(qtyDec),
      priority: d.priority || 'NORMAL',
      priorityScore: PRIORITY_SCORES[d.priority] || 50,
      requiredDate: d.requiredDate,
      scheduledStartDate: effectiveStart <= effectiveEnd ? effectiveStart : effectiveEnd,
      scheduledEndDate: effectiveEnd >= effectiveStart ? effectiveEnd : effectiveStart,
      estimatedDurationMinutes: formatQuantity(totalDurationDec),
      currencyCode: d.currencyCode || 'PKR',
      estimatedCost: roundedCost,
      materialReadiness,
      shortageDetails
    });
  }

  return {
    plannedOrders,
    capacityAllocations: allocations,
    exceptions,
    metrics: {
      totalPlannedOrders: plannedOrders.length,
      totalBottleneckCount: bottleneckSet.size,
      totalExceptionCount: exceptions.length,
      estimatedTotalCost: formatMoney(estimatedTotalCostDec)
    }
  };
}

function serializeCapacityCalendar(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    workCenterId: row.work_center_id,
    workCenterCode: row.work_center_code || null,
    workCenterName: row.work_center_name || null,
    calendarDate: formatDateColumn(row.calendar_date),
    dayOfWeek:
      row.day_of_week !== null && row.day_of_week !== undefined ? Number(row.day_of_week) : null,
    shiftHours: String(row.shift_hours),
    efficiencyPct: String(row.efficiency_pct),
    maintenanceDowntimeMinutes: Number(row.maintenance_downtime_minutes || 0),
    isWorkingDay: Boolean(row.is_working_day),
    notes: row.notes || null,
    updatedAt: row.updated_at
  };
}

function serializeDemandPlan(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    demandNumber: row.demand_number,
    demandSource: row.demand_source,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    locationId: row.location_id,
    routingId: row.routing_id || null,
    bomRevisionId: row.bom_revision_id || null,
    requiredQty: formatQuantity(row.required_qty),
    requiredDate: formatDateColumn(row.required_date),
    priority: row.priority,
    currencyCode: row.currency_code || 'PKR',
    status: row.status,
    notes: row.notes || null,
    version: Number(row.version || 1),
    createdAt: row.created_at
  };
}

function serializePlannedOrder(row) {
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    demandPlanId: row.demand_plan_id || null,
    plannedOrderNumber: row.planned_order_number,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    uomId: row.uom_id,
    locationId: row.location_id,
    routingId: row.routing_id || null,
    bomRevisionId: row.bom_revision_id || null,
    plannedQty: formatQuantity(row.planned_qty),
    priority: row.priority,
    priorityScore: Number(row.priority_score || 50),
    requiredDate: formatDateColumn(row.required_date),
    scheduledStartDate: formatDateColumn(row.scheduled_start_date),
    scheduledEndDate: formatDateColumn(row.scheduled_end_date),
    estimatedDurationMinutes: formatQuantity(row.estimated_duration_minutes),
    currencyCode: row.currency_code || 'PKR',
    estimatedCost: formatMoney(row.estimated_cost || '0'),
    materialReadiness: row.material_readiness,
    shortageDetails: Array.isArray(row.shortage_details) ? row.shortage_details : [],
    status: row.status,
    releasedProductionOrderId: row.released_production_order_id || null,
    releasedMoNumber: row.released_mo_number || null,
    releasedBy: row.released_by || null,
    releasedAt: row.released_at || null,
    notes: row.notes || null
  };
}

function serializeCapacityAllocation(row) {
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    plannedOrderId: row.planned_order_id || null,
    sourceKind: row.source_kind,
    workCenterId: row.work_center_id,
    workCenterCode: row.work_center_code || null,
    operationSeq: Number(row.operation_seq),
    allocationDate: formatDateColumn(row.allocation_date),
    allocatedMinutes: formatQuantity(row.allocated_minutes),
    dailyCapacityMinutes: formatQuantity(row.daily_capacity_minutes),
    utilizationPct: String(row.utilization_pct),
    isOverloaded: Boolean(row.is_overloaded)
  };
}

function serializePlanningException(row) {
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    plannedOrderId: row.planned_order_id || null,
    workCenterId: row.work_center_id || null,
    workCenterCode: row.work_center_code || null,
    productId: row.product_id || null,
    productSku: row.product_sku || null,
    exceptionType: row.exception_type,
    severity: row.severity,
    resolutionStatus: row.resolution_status,
    exceptionDate: formatDateColumn(row.exception_date),
    message: row.message,
    metadata: row.metadata || {},
    createdAt: row.created_at
  };
}

function serializeProductionSchedule(
  row,
  { plannedOrders = [], capacityAllocations = [], exceptions = [] } = {}
) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    scheduleNumber: row.schedule_number,
    name: row.name,
    horizonStart: formatDateColumn(row.horizon_start),
    horizonEnd: formatDateColumn(row.horizon_end),
    schedulingMode: row.scheduling_mode,
    includeSalesOrders: Boolean(row.include_sales_orders),
    includeCommittedMoLoad: Boolean(row.include_committed_mo_load),
    currencyCode: row.currency_code || 'PKR',
    status: row.status,
    totalPlannedOrders: Number(row.total_planned_orders || 0),
    totalBottleneckCount: Number(row.total_bottleneck_count || 0),
    totalExceptionCount: Number(row.total_exception_count || 0),
    estimatedTotalCost: formatMoney(row.estimated_total_cost || '0'),
    notes: row.notes || null,
    rejectionReason: row.rejection_reason || null,
    createdBy: row.created_by || null,
    submittedBy: row.submitted_by || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    version: Number(row.version || 1),
    plannedOrders,
    capacityAllocations,
    exceptions,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

module.exports = {
  PRIORITY_SCORES,
  formatDateColumn,
  addDaysIso,
  assertVersionMatch,
  assertValidScheduleTransition,
  assertScheduleApprovalSoD,
  assertPlannedOrderReschedulable,
  computeWorkCenterDailyCapacity,
  runFiniteCapacityScheduler,
  serializeCapacityCalendar,
  serializeDemandPlan,
  serializePlannedOrder,
  serializeCapacityAllocation,
  serializePlanningException,
  serializeProductionSchedule
};
