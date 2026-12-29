'use strict';

const domain = require('../../../server/src/modules/production-planning/domain');

describe('Phase 41 Production Planning & Finite Capacity Scheduling Engine', () => {
  test('computes daily work center capacity incorporating shift hours, efficiency %, and maintenance downtime', () => {
    const wc = { id: 'wc-1', shiftHoursPerDay: '8.00', capacityUnits: '2.0000' };
    const defaultCap = domain.computeWorkCenterDailyCapacity({
      workCenter: wc,
      dateIso: '2026-12-30'
    });
    expect(defaultCap.toString()).toBe('960'); // 8 * 60 * 2

    const overrideMap = new Map([
      [
        'wc-1|2026-12-30',
        { shiftHours: '6', efficiencyPct: '90', maintenanceDowntimeMinutes: 60, isWorkingDay: true }
      ]
    ]);
    const customCap = domain.computeWorkCenterDailyCapacity({
      workCenter: wc,
      dateIso: '2026-12-30',
      calendarOverrides: overrideMap
    });
    // 6 * 60 * 2 * 0.90 - 60 = 648 - 60 = 588
    expect(customCap.toString()).toBe('588');
  });

  test('schedules prioritized demand finitely around committed MO load, detects bottlenecks, shortages, and past-due dates', () => {
    const workCentersById = new Map([
      [
        'wc-1',
        {
          id: 'wc-1',
          workCenterCode: 'WC-LASER',
          shiftHoursPerDay: '4.00',
          capacityUnits: '1.0000',
          hourlyRate: '1000.0000'
        }
      ]
    ]);
    // Daily cap = 240 mins
    const routingsByProductId = new Map([
      [
        'prod-fg',
        {
          id: 'rt-1',
          operations: [
            {
              operationSeq: 10,
              workCenterId: 'wc-1',
              setupMinutes: 0,
              runMinutesPerUnit: '120.0000'
            }
          ]
        }
      ]
    ]);

    const res = domain.runFiniteCapacityScheduler({
      horizonStart: '2026-12-30',
      horizonEnd: '2027-01-02',
      schedulingMode: 'FINITE_CAPACITY',
      committedMoLoads: [
        {
          workCenterId: 'wc-1',
          operationSeq: 10,
          targetDate: '2026-12-30',
          remainingMinutes: '120.0000'
        }
      ],
      demandItems: [
        {
          demandPlanId: 'dmd-low',
          productId: 'prod-fg',
          productSku: 'FG-01',
          uomId: 'u-1',
          locationId: 'loc-1',
          bomRevisionId: 'rev-1',
          requiredQty: '2.0000', // 240 mins
          requiredDate: '2026-12-30',
          priority: 'LOW'
        },
        {
          demandPlanId: 'dmd-urg',
          productId: 'prod-fg',
          productSku: 'FG-01',
          uomId: 'u-1',
          locationId: 'loc-1',
          bomRevisionId: 'rev-1',
          requiredQty: '1.0000', // 120 mins -> fills rest of Day 1 (120 + 120 = 240 => 100% bottleneck!)
          requiredDate: '2026-12-30',
          priority: 'URGENT'
        }
      ],
      workCentersById,
      routingsByProductId,
      balancesByProduct: new Map([['rm-1', { onHandQty: '2.0000', reservedQty: '0.0000' }]]),
      bomComponentsByRevisionId: new Map([
        [
          'rev-1',
          [
            {
              componentProductId: 'rm-1',
              componentSku: 'RM-STEEL',
              unitCost: '500.0000',
              quantityPerBase: '2.0000'
            }
          ]
        ]
      ])
    });

    expect(res.plannedOrders).toHaveLength(2);
    // URGENT runs first cleanly on Day 1 (materials: 2 available -> AVAILABLE)
    expect(res.plannedOrders[0].demandPlanId).toBe('dmd-urg');
    expect(res.plannedOrders[0].scheduledEndDate).toBe('2026-12-30');
    expect(res.plannedOrders[0].materialReadiness).toBe('AVAILABLE');

    // LOW pushes onto Day 2 (2026-12-31 > required 2026-12-30 => PAST_DUE + MATERIAL_SHORTAGE)
    expect(res.plannedOrders[1].demandPlanId).toBe('dmd-low');
    expect(res.plannedOrders[1].scheduledStartDate).toBe('2026-12-31');
    expect(res.plannedOrders[1].materialReadiness).toBe('SHORTAGE');
    expect(res.metrics.totalBottleneckCount).toBeGreaterThanOrEqual(2);
    expect(res.exceptions.some((e) => e.exceptionType === 'PAST_DUE_DEMAND')).toBe(true);
    expect(res.exceptions.some((e) => e.exceptionType === 'MATERIAL_SHORTAGE')).toBe(true);
  });

  test('blocks rescheduling released planned orders and enforces schedule approval SoD', () => {
    expect(() =>
      domain.assertPlannedOrderReschedulable({
        plannedOrderNumber: 'PLO-000001',
        status: 'RELEASED',
        releasedMoNumber: 'MO-000005'
      })
    ).toThrow(/RELEASED/i);

    expect(() =>
      domain.assertScheduleApprovalSoD({ scheduleNumber: 'SCH-000001', createdBy: 'u-1' }, 'u-1')
    ).toThrow(/Maker-Checker SoD/i);
  });

  test('produces reproducible identical output across repeated runs on identical inputs', () => {
    const args = {
      horizonStart: '2026-12-30',
      horizonEnd: '2026-12-31',
      demandItems: [
        {
          demandPlanId: 'd-1',
          productId: 'p-1',
          uomId: 'u-1',
          locationId: 'l-1',
          requiredQty: '3.0000',
          requiredDate: '2026-12-31',
          priority: 'NORMAL',
          unitCost: '100.0000'
        }
      ]
    };
    const r1 = domain.runFiniteCapacityScheduler(args);
    const r2 = domain.runFiniteCapacityScheduler(args);
    expect(r1).toEqual(r2);
  });
});
