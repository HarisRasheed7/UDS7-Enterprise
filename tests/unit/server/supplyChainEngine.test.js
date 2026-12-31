'use strict';

const scmDomain = require('../../../server/src/modules/supply-chain/domain');

describe('Supply Chain Planning & Analytics Domain Engines', () => {
  test('computes deterministic EOQ and explainable replenishment recommendations', () => {
    const eoq = scmDomain.computeEoqQty({
      annualDemandQty: '1000.0000',
      orderingCostPkr: '500.0000',
      holdingCostRatePct: '20.0000',
      unitCostPkr: '100.0000'
    });
    // sqrt(2 * 1000 * 500 / 20) = sqrt(50000) ~= 223.6068
    expect(Number(eoq)).toBeCloseTo(223.6068, 3);

    const purchaseRec = scmDomain.evaluateReplenishmentPolicy({
      policy: {
        policy_code: 'SCP-000001',
        replenishment_method: 'REORDER_POINT',
        min_stock_qty: '5.0000',
        max_stock_qty: '40.0000',
        reorder_point_qty: '15.0000',
        safety_stock_qty: '5.0000',
        order_multiple_qty: '5.0000',
        lead_time_days: 7,
        unit_cost_pkr: '120.0000'
      },
      supplyDemandSnapshot: {
        onHandQty: '10.0000',
        reservedQty: '2.0000',
        incomingPoQty: '4.0000',
        openDemandQty: '6.0000'
      },
      horizonStart: '2027-01-01'
    });

    // netAvailable = 10 - 2 + 4 - 6 = 6.0000 <= 15 -> target 40 -> raw 34 -> ceil multiple 5 => 35.0000
    expect(purchaseRec.needsAction).toBe(true);
    expect(purchaseRec.actionType).toBe('PURCHASE');
    expect(purchaseRec.netAvailableQty).toBe('6.0000');
    expect(purchaseRec.recommendedQty).toBe('35.0000');
    expect(purchaseRec.calculationBreakdown.orderMultipleQty).toBe('5.0000');
    expect(purchaseRec.expectedArrivalDate).toBe('2027-01-08');
  });

  test('enforces SoD approval and rejects unapproved recommendation conversion', () => {
    expect(() =>
      scmDomain.validateRunDecision({
        run: { run_number: 'SCR-000001', status: 'PENDING_APPROVAL', submitted_by: 'u1' },
        decision: 'APPROVE',
        actorUserId: 'u1'
      })
    ).toThrow(/SOD_SCM_RECOMMENDATION_APPROVAL/);

    expect(() =>
      scmDomain.validateRecommendationExecution({
        run: { run_number: 'SCR-000001', status: 'PENDING_APPROVAL' },
        recommendation: {
          recommendation_number: 'SCRC-000001',
          status: 'RECOMMENDED',
          recommended_qty: '10.0000',
          action_type: 'PURCHASE'
        }
      })
    ).toThrow(/cannot execute before approval/);
  });

  test('computes weighted supplier scorecards and detects stockout, lead-time, and quality risks', () => {
    const score = scmDomain.computeSupplierScorecard({
      totalPoCount: 4,
      totalReceiptCount: 4,
      onTimeCount: 4,
      totalOrderedQty: '100',
      totalReceivedQty: '100',
      totalQualityCount: 4,
      passedQualityCount: 4,
      avgLeadTimeDays: 6,
      promisedLeadTimeDays: 7,
      totalSpendPkr: '250000.0000'
    });
    expect(score.overallScorePct).toBe('100.00');
    expect(score.performanceTier).toBe('STRATEGIC');

    const poorScore = scmDomain.computeSupplierScorecard({
      totalPoCount: 4,
      totalReceiptCount: 4,
      onTimeCount: 1,
      totalOrderedQty: '100',
      totalReceivedQty: '50',
      totalQualityCount: 4,
      passedQualityCount: 2,
      avgLeadTimeDays: 14,
      promisedLeadTimeDays: 7
    });
    expect(poorScore.performanceTier).toBe('RESTRICTED');

    const risks = scmDomain.detectSupplyRisks({
      policies: [
        {
          product_id: 'p1',
          location_id: 'l1',
          product_sku: 'RM-01',
          location_code: 'WH1',
          safety_stock_qty: '10.0000',
          unit_cost_pkr: '100.0000'
        }
      ],
      supplyDemandMap: new Map([
        ['p1|l1', { onHandQty: '2', reservedQty: '0', incomingPoQty: '0', openDemandQty: '5' }]
      ]),
      scorecards: [
        {
          supplier_id: 's1',
          supplier_code: 'SUP-1',
          promised_lead_time_days: '7.00',
          avg_lead_time_days: '14.00',
          quality_pass_rate_pct: '70.00'
        }
      ]
    });
    expect(risks.map((r) => r.riskType)).toEqual(
      expect.arrayContaining(['STOCKOUT_IMMINENT', 'LEAD_TIME_SPIKE', 'SUPPLIER_QUALITY_DROP'])
    );
  });
});
