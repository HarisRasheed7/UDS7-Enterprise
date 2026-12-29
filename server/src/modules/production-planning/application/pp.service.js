'use strict';

const { PERMISSIONS } = require('@platform/shared');
const { stringify } = require('csv-stringify/sync');
const { executeWithDeadlockRetry, withTenantTransaction } = require('../../../database');
const { manufacturingService } = require('../../manufacturing');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizePlanning,
  emitPlanningAudit,
  runWithPlanningIdempotency
} = require('./ppSupport');

async function listCapacityCalendars({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listCapacityCalendars(client, tenantContext.organizationId, filters)
  );
}

async function upsertCapacityCalendar({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const wc = await repo.findWorkCenterById(client, orgId, payload.workCenterId);
    if (!wc) throw new NotFoundError('Work center not found.');

    const saved = await repo.upsertCapacityCalendar(
      client,
      orgId,
      payload,
      tenantContext.userId || null
    );

    await emitPlanningAudit(client, tenantContext, {
      action: 'PP_CAPACITY_CALENDAR_SAVED',
      entityType: 'pp_capacity_calendar',
      auditEntityType: 'CAPACITY_CALENDAR',
      entityId: saved.id,
      summary: `Updated capacity calendar for work center ${wc.work_center_code}`,
      context
    });
    return saved;
  });
}

async function listDemandPlans({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listDemandPlans(client, tenantContext.organizationId, filters)
  );
}

async function createDemandPlan({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const prod = await repo.findProductById(client, orgId, payload.productId);
    if (!prod || prod.status !== 'ACTIVE') throw new NotFoundError('Active product not found.');
    const loc = await repo.findLocationById(client, orgId, payload.locationId);
    if (!loc || loc.status !== 'ACTIVE') throw new NotFoundError('Active location not found.');

    const demandNumber = await repo.allocatePpSequence(client, orgId, 'DEMAND_PLAN', 'DMD');
    const created = await repo.insertDemandPlan(client, orgId, {
      ...payload,
      demandNumber,
      uomId: payload.uomId || prod.default_uom_id,
      createdBy: tenantContext.userId || null
    });

    await emitPlanningAudit(client, tenantContext, {
      action: 'PP_DEMAND_PLAN_CREATED',
      entityType: 'pp_demand_plan',
      auditEntityType: 'DEMAND_PLAN',
      entityId: created.id,
      documentNumber: created.demandNumber,
      summary: `Created demand ${created.demandNumber} (${created.requiredQty} x ${prod.sku}, priority ${created.priority})`,
      context
    });
    return created;
  });
}

async function buildAndPersistScheduleArtifactsInTx(
  client,
  orgId,
  scheduleId,
  {
    horizonStart,
    horizonEnd,
    schedulingMode,
    includeSalesOrders,
    includeCommittedMoLoad,
    demandPlanIds = null,
    excludedDemandPlanIds = new Set(),
    alreadyReleasedMoLoadExtras = []
  }
) {
  const manualDemand = await repo.loadActiveDemandItemsForPlanning(client, orgId, {
    demandPlanIds,
    horizonEnd
  });
  const salesDemand = includeSalesOrders
    ? await repo.loadOpenSalesOrderDemands(client, orgId, horizonEnd)
    : [];

  const filteredManual = manualDemand.filter((d) => !excludedDemandPlanIds.has(d.demandPlanId));
  const allDemand = [...filteredManual, ...salesDemand];

  const workCentersById = await repo.loadWorkCentersMap(client, orgId);
  const routingsByProductId = await repo.loadActiveRoutingsByProductMap(client, orgId);
  const committedMoLoads = includeCommittedMoLoad
    ? [...(await repo.loadCommittedMoLoads(client, orgId)), ...alreadyReleasedMoLoadExtras]
    : [...alreadyReleasedMoLoadExtras];
  const balancesByProduct = await repo.loadBalancesByProductMap(client, orgId);

  const calRows = await repo.listCapacityCalendars(client, orgId);
  const calendarOverrides = new Map();
  const dowCalendars = new Map();
  for (const cal of calRows) {
    if (cal.calendarDate) {
      calendarOverrides.set(`${cal.workCenterId}|${cal.calendarDate}`, cal);
    } else if (cal.dayOfWeek !== null) {
      dowCalendars.set(`${cal.workCenterId}|${cal.dayOfWeek}`, cal);
    }
  }

  const revIds = [...new Set(allDemand.map((d) => d.bomRevisionId).filter(Boolean))];
  const bomComponentsByRevisionId = await repo.loadBomComponentsByRevisionMap(
    client,
    orgId,
    revIds
  );

  const result = domain.runFiniteCapacityScheduler({
    horizonStart,
    horizonEnd,
    schedulingMode,
    demandItems: allDemand,
    committedMoLoads,
    workCentersById,
    routingsByProductId,
    calendarOverrides,
    dowCalendars,
    balancesByProduct,
    bomComponentsByRevisionId
  });

  const plannedOrderIdsByIdx = new Map();
  for (let i = 0; i < result.plannedOrders.length; i += 1) {
    const po = result.plannedOrders[i];
    const poNum = await repo.allocatePpSequence(client, orgId, 'PLANNED_ORDER', 'PLO');
    const poId = await repo.insertPlannedOrder(client, orgId, scheduleId, {
      ...po,
      plannedOrderNumber: poNum
    });
    plannedOrderIdsByIdx.set(i, poId);
  }

  for (const alloc of result.capacityAllocations) {
    const poId =
      alloc.plannedOrderIndex !== null && alloc.plannedOrderIndex !== undefined
        ? plannedOrderIdsByIdx.get(alloc.plannedOrderIndex) || null
        : null;
    await repo.insertCapacityAllocation(client, orgId, scheduleId, {
      ...alloc,
      plannedOrderId: poId
    });
  }

  for (const exc of result.exceptions) {
    const poId =
      exc.plannedOrderIndex !== null && exc.plannedOrderIndex !== undefined
        ? plannedOrderIdsByIdx.get(exc.plannedOrderIndex) || null
        : null;
    await repo.insertPlanningException(client, orgId, scheduleId, {
      ...exc,
      plannedOrderId: poId
    });
  }

  return result.metrics;
}

async function listProductionSchedules({ pool, tenantContext, tenantCache = null }) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listProductionSchedules(client, tenantContext.organizationId)
  );
}

async function getProductionScheduleById({ pool, tenantContext, tenantCache = null, scheduleId }) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const sch = await repo.findProductionScheduleById(
      client,
      tenantContext.organizationId,
      scheduleId
    );
    if (!sch) throw new NotFoundError('Production schedule not found.');
    return sch;
  });
}

async function createProductionSchedule({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executeRun = async () => {
      if (payload.horizonEnd < payload.horizonStart) {
        throw new BusinessRuleError('horizonEnd must be on or after horizonStart.');
      }

      const schNumber = await repo.allocatePpSequence(client, orgId, 'SCHEDULE', 'SCH');
      const schId = await repo.insertProductionSchedule(client, orgId, {
        ...payload,
        scheduleNumber: schNumber,
        status: payload.submitImmediately ? 'PENDING_APPROVAL' : 'DRAFT',
        createdBy: tenantContext.userId || null
      });

      const metrics = await buildAndPersistScheduleArtifactsInTx(client, orgId, schId, {
        horizonStart: payload.horizonStart,
        horizonEnd: payload.horizonEnd,
        schedulingMode: payload.schedulingMode,
        includeSalesOrders: payload.includeSalesOrders !== false,
        includeCommittedMoLoad: payload.includeCommittedMoLoad !== false,
        demandPlanIds: payload.demandPlanIds || null
      });

      await repo.updateScheduleSummaryAndStatus(client, orgId, schId, {
        ...metrics,
        updatedBy: tenantContext.userId || null
      });

      const full = await repo.findProductionScheduleById(client, orgId, schId);
      await emitPlanningAudit(client, tenantContext, {
        action: 'PP_SCHEDULE_GENERATED',
        entityType: 'pp_production_schedule',
        auditEntityType: 'SCHEDULE',
        entityId: full.id,
        documentNumber: full.scheduleNumber,
        summary: `Generated schedule ${full.scheduleNumber}: ${full.totalPlannedOrders} planned order(s), ${full.totalBottleneckCount} bottleneck(s), ${full.totalExceptionCount} exception(s)`,
        outboxEventType: 'planning.schedule.generated',
        outboxPayload: { scheduleId: full.id, scheduleNumber: full.scheduleNumber },
        context
      });
      return full;
    };

    if (payload.idempotencyKey) {
      const res = await runWithPlanningIdempotency(client, tenantContext, {
        operationScope: 'PP_SCHEDULE_CREATE',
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

async function submitProductionSchedule({
  pool,
  tenantContext,
  tenantCache = null,
  scheduleId,
  payload = {},
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const sch = await repo.findProductionScheduleById(client, orgId, scheduleId, {
      forUpdate: true
    });
    if (!sch) throw new NotFoundError('Production schedule not found.');
    assertVersion(sch.version, payload.expectedVersion, 'production schedule');
    domain.assertValidScheduleTransition(sch.status, 'PENDING_APPROVAL');

    await repo.updateScheduleSummaryAndStatus(client, orgId, sch.id, {
      status: 'PENDING_APPROVAL',
      submittedBy: tenantContext.userId || null,
      submittedAt: new Date().toISOString(),
      updatedBy: tenantContext.userId || null
    });

    const fresh = await repo.findProductionScheduleById(client, orgId, sch.id);
    await emitPlanningAudit(client, tenantContext, {
      action: 'PP_SCHEDULE_SUBMITTED',
      entityType: 'pp_production_schedule',
      auditEntityType: 'SCHEDULE',
      entityId: fresh.id,
      documentNumber: fresh.scheduleNumber,
      summary: `Submitted schedule ${fresh.scheduleNumber} for approval`,
      context
    });
    return fresh;
  });
}

async function decideProductionSchedule({
  pool,
  tenantContext,
  tenantCache = null,
  scheduleId,
  payload,
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_APPROVE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const runDecision = async () => {
      const sch = await repo.findProductionScheduleById(client, orgId, scheduleId, {
        forUpdate: true
      });
      if (!sch) throw new NotFoundError('Production schedule not found.');
      assertVersion(sch.version, payload.expectedVersion, 'production schedule');

      if (payload.decision === 'REJECT') {
        domain.assertValidScheduleTransition(sch.status, 'DRAFT');
        domain.assertScheduleApprovalSoD(sch, tenantContext.userId);
        await repo.updateScheduleSummaryAndStatus(client, orgId, sch.id, {
          status: 'DRAFT',
          rejectionReason: payload.reason || 'Returned to planner for adjustment',
          updatedBy: tenantContext.userId || null
        });
      } else if (payload.decision === 'SUPERSEDE') {
        domain.assertValidScheduleTransition(sch.status, 'SUPERSEDED');
        await repo.updateScheduleSummaryAndStatus(client, orgId, sch.id, {
          status: 'SUPERSEDED',
          updatedBy: tenantContext.userId || null
        });
      } else {
        domain.assertValidScheduleTransition(sch.status, 'APPROVED');
        domain.assertScheduleApprovalSoD(sch, tenantContext.userId);
        await repo.updateScheduleSummaryAndStatus(client, orgId, sch.id, {
          status: 'APPROVED',
          approvedBy: tenantContext.userId || null,
          approvedAt: new Date().toISOString(),
          updatedBy: tenantContext.userId || null
        });
      }

      const fresh = await repo.findProductionScheduleById(client, orgId, sch.id);
      await emitPlanningAudit(client, tenantContext, {
        action: `PP_SCHEDULE_${payload.decision}`,
        entityType: 'pp_production_schedule',
        auditEntityType: 'SCHEDULE',
        entityId: fresh.id,
        documentNumber: fresh.scheduleNumber,
        summary: `${payload.decision} executed on schedule ${fresh.scheduleNumber}`,
        context
      });
      return fresh;
    };

    if (payload.idempotencyKey) {
      const res = await runWithPlanningIdempotency(client, tenantContext, {
        operationScope: 'PP_SCHEDULE_DECIDE',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: { scheduleId, ...payload },
        execute: runDecision
      });
      return res.data;
    }
    return runDecision();
  });
}

async function replanProductionSchedule({
  pool,
  tenantContext,
  tenantCache = null,
  scheduleId,
  payload = {},
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const sch = await repo.findProductionScheduleById(client, orgId, scheduleId, {
      forUpdate: true
    });
    if (!sch) throw new NotFoundError('Production schedule not found.');
    assertVersion(sch.version, payload.expectedVersion, 'production schedule');
    if (sch.status === 'SUPERSEDED' || sch.status === 'RELEASED') {
      throw new BusinessRuleError(`Cannot re-plan schedule in status ${sch.status}.`);
    }

    // Preserve any already-RELEASED planned orders untouched!
    const releasedOrders = (sch.plannedOrders || []).filter((p) => p.status === 'RELEASED');
    const excludedDemandPlanIds = new Set(
      releasedOrders.map((p) => p.demandPlanId).filter(Boolean)
    );

    await repo.deleteUnreleasedScheduleArtifacts(client, orgId, sch.id);

    const metrics = await buildAndPersistScheduleArtifactsInTx(client, orgId, sch.id, {
      horizonStart: sch.horizonStart,
      horizonEnd: sch.horizonEnd,
      schedulingMode: sch.schedulingMode,
      includeSalesOrders: sch.includeSalesOrders,
      includeCommittedMoLoad: sch.includeCommittedMoLoad,
      excludedDemandPlanIds
    });

    await repo.updateScheduleSummaryAndStatus(client, orgId, sch.id, {
      totalPlannedOrders: releasedOrders.length + metrics.totalPlannedOrders,
      totalBottleneckCount: metrics.totalBottleneckCount,
      totalExceptionCount: metrics.totalExceptionCount,
      estimatedTotalCost: metrics.estimatedTotalCost,
      updatedBy: tenantContext.userId || null
    });

    const fresh = await repo.findProductionScheduleById(client, orgId, sch.id);
    await emitPlanningAudit(client, tenantContext, {
      action: 'PP_SCHEDULE_REPLANNED',
      entityType: 'pp_production_schedule',
      auditEntityType: 'SCHEDULE',
      entityId: fresh.id,
      documentNumber: fresh.scheduleNumber,
      summary: `Re-planned ${fresh.scheduleNumber} (preserved ${releasedOrders.length} released order(s), recalculated ${metrics.totalExceptionCount} exception(s))`,
      context
    });
    return fresh;
  });
}

async function reschedulePlannedOrder({
  pool,
  tenantContext,
  tenantCache = null,
  plannedOrderId,
  payload,
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const po = await repo.findPlannedOrderById(client, orgId, plannedOrderId, { forUpdate: true });
    if (!po) throw new NotFoundError('Planned order not found.');
    domain.assertPlannedOrderReschedulable(po);

    const endIso = payload.scheduledEndDate || payload.scheduledStartDate;
    if (endIso < payload.scheduledStartDate) {
      throw new BusinessRuleError('scheduledEndDate cannot precede scheduledStartDate.');
    }

    await repo.updatePlannedOrderReschedule(client, orgId, po.id, {
      scheduledStartDate: payload.scheduledStartDate,
      scheduledEndDate: endIso,
      priority: payload.priority,
      notes: payload.notes
    });

    const fresh = await repo.findPlannedOrderById(client, orgId, po.id);
    await emitPlanningAudit(client, tenantContext, {
      action: 'PP_PLANNED_ORDER_RESCHEDULED',
      entityType: 'pp_planned_order',
      auditEntityType: 'PLANNED_ORDER',
      entityId: fresh.id,
      documentNumber: fresh.plannedOrderNumber,
      summary: `Rescheduled ${fresh.plannedOrderNumber} to ${fresh.scheduledStartDate}..${fresh.scheduledEndDate}`,
      context
    });
    return fresh;
  });
}

async function releasePlannedOrder({
  pool,
  tenantContext,
  tenantCache = null,
  plannedOrderId,
  payload = {},
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_RELEASE
  });

  return executeWithDeadlockRetry(() =>
    withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;

      const executeRelease = async () => {
        const po = await repo.findPlannedOrderById(client, orgId, plannedOrderId, {
          forUpdate: true
        });
        if (!po) throw new NotFoundError('Planned order not found.');
        if (po.status === 'RELEASED') {
          throw new ConflictError(
            `Planned order "${po.plannedOrderNumber}" was already released as ${po.releasedMoNumber}.`
          );
        }

        const sch = await repo.findProductionScheduleById(client, orgId, po.scheduleId, {
          forUpdate: true
        });
        if (!['APPROVED', 'PARTIALLY_RELEASED'].includes(sch.status)) {
          throw new BusinessRuleError(
            `Schedule "${sch.scheduleNumber}" must be APPROVED before releasing planned orders (current: ${sch.status}).`
          );
        }

        const moPayload = {
          productId: po.productId,
          uomId: po.uomId,
          routingId: po.routingId || undefined,
          bomRevisionId: po.bomRevisionId || undefined,
          sourceLocationId: po.locationId,
          destinationLocationId: payload.destinationLocationId || po.locationId,
          plannedQty: po.plannedQty,
          priority: po.priority,
          plannedStartDate: po.scheduledStartDate,
          plannedEndDate: po.scheduledEndDate,
          currencyCode: po.currencyCode,
          submitImmediately: Boolean(payload.submitImmediately),
          notes: `Released from Production Schedule ${sch.scheduleNumber} (${po.plannedOrderNumber})`
        };
        if (!po.bomRevisionId) {
          moPayload.materials = [
            {
              componentProductId: po.productId,
              uomId: po.uomId,
              plannedQty: po.plannedQty
            }
          ];
        }

        const mo = await manufacturingService.createProductionOrderInTx(
          client,
          tenantContext,
          moPayload,
          { context }
        );

        await repo.markPlannedOrderReleased(client, orgId, po.id, {
          productionOrderId: mo.id,
          moNumber: mo.moNumber,
          releasedBy: tenantContext.userId || null
        });

        const updatedSchedule = await repo.findProductionScheduleById(client, orgId, sch.id);
        const allReleased = (updatedSchedule.plannedOrders || []).every(
          (o) => o.status === 'RELEASED' || o.status === 'CANCELLED'
        );
        await repo.updateScheduleSummaryAndStatus(client, orgId, sch.id, {
          status: allReleased ? 'RELEASED' : 'PARTIALLY_RELEASED',
          updatedBy: tenantContext.userId || null
        });

        const releasedPo = await repo.findPlannedOrderById(client, orgId, po.id);
        await emitPlanningAudit(client, tenantContext, {
          action: 'PP_PLANNED_ORDER_RELEASED',
          entityType: 'pp_planned_order',
          auditEntityType: 'PLANNED_ORDER',
          entityId: releasedPo.id,
          documentNumber: releasedPo.plannedOrderNumber,
          summary: `Released planned order ${releasedPo.plannedOrderNumber} -> Manufacturing Order ${mo.moNumber}`,
          outboxEventType: 'planning.order.released',
          outboxPayload: {
            plannedOrderId: releasedPo.id,
            productionOrderId: mo.id,
            moNumber: mo.moNumber
          },
          context
        });

        return {
          plannedOrder: releasedPo,
          productionOrder: mo
        };
      };

      if (payload.idempotencyKey) {
        const res = await runWithPlanningIdempotency(client, tenantContext, {
          operationScope: 'PP_ORDER_RELEASE',
          idempotencyKey: payload.idempotencyKey,
          requestPayload: { plannedOrderId, ...payload },
          execute: executeRelease
        });
        return res.data;
      }
      return executeRelease();
    })
  );
}

async function exportScheduleCsv({
  pool,
  tenantContext,
  tenantCache = null,
  scheduleId,
  context = {}
}) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_EXPORT
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const sch = await repo.findProductionScheduleById(
      client,
      tenantContext.organizationId,
      scheduleId
    );
    if (!sch) throw new NotFoundError('Production schedule not found.');

    const csv = stringify(
      (sch.plannedOrders || []).map((o) => ({
        schedule_number: sch.scheduleNumber,
        planned_order_number: o.plannedOrderNumber,
        product_sku: o.productSku || o.productId,
        planned_qty: o.plannedQty,
        priority: o.priority,
        required_date: o.requiredDate,
        scheduled_start_date: o.scheduledStartDate,
        scheduled_end_date: o.scheduledEndDate,
        duration_minutes: o.estimatedDurationMinutes,
        material_readiness: o.materialReadiness,
        estimated_cost_pkr: o.estimatedCost,
        status: o.status,
        released_mo_number: o.releasedMoNumber || ''
      })),
      { header: true }
    );

    await emitPlanningAudit(client, tenantContext, {
      action: 'PP_SCHEDULE_EXPORTED',
      entityType: 'pp_production_schedule',
      auditEntityType: 'EXPORT',
      entityId: sch.id,
      documentNumber: sch.scheduleNumber,
      summary: `Exported CSV schedule ${sch.scheduleNumber}`,
      context
    });

    return {
      filename: `${sch.scheduleNumber}-schedule.csv`,
      csv
    };
  });
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizePlanning({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PLANNING_SCHEDULE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAuditEvents(client, tenantContext.organizationId, filters)
  );
}

module.exports = {
  listCapacityCalendars,
  upsertCapacityCalendar,
  listDemandPlans,
  createDemandPlan,
  listProductionSchedules,
  getProductionScheduleById,
  createProductionSchedule,
  submitProductionSchedule,
  decideProductionSchedule,
  replanProductionSchedule,
  reschedulePlannedOrder,
  releasePlannedOrder,
  exportScheduleCsv,
  listAuditEvents
};
