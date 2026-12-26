'use strict';

const domain = require('../../../server/src/modules/manufacturing/domain');

describe('Phase 39 Manufacturing & MRP Domain Engine', () => {
  test('evaluates material availability, partial reservations, and component shortages cleanly', () => {
    const res = domain.evaluateMaterialAvailability({
      reserveAvailable: true,
      materialLines: [
        {
          id: 'mat-1',
          componentProductId: 'prod-a',
          uomId: 'uom-ea',
          plannedQty: '10.0000',
          reservedQty: '0.0000',
          issuedQty: '0.0000',
          unitCost: '150.0000'
        },
        {
          id: 'mat-2',
          componentProductId: 'prod-b',
          substitutionProductId: 'prod-b-alt',
          uomId: 'uom-ea',
          plannedQty: '8.0000',
          reservedQty: '0.0000',
          issuedQty: '0.0000',
          unitCost: '200.0000'
        }
      ],
      balancesByProduct: new Map([
        ['prod-a', { onHandQty: '15.0000', reservedQty: '5.0000', valuationCost: '160.0000' }],
        ['prod-b-alt', { onHandQty: '3.0000', reservedQty: '0.0000', valuationCost: '190.0000' }]
      ])
    });

    expect(res.hasShortages).toBe(true);
    expect(res.shortageCount).toBe(1);
    expect(res.lines[0].qtyToReserve).toBe('10.0000');
    expect(res.lines[0].shortageQty).toBe('0.0000');
    expect(res.lines[0].status).toBe('RESERVED');

    expect(res.lines[1].activeProductId).toBe('prod-b-alt');
    expect(res.lines[1].qtyToReserve).toBe('3.0000');
    expect(res.lines[1].shortageQty).toBe('5.0000');
    expect(res.lines[1].status).toBe('SHORTAGE');
  });

  test('computes deterministic operation overhead and finished goods / wastage WIP valuation', () => {
    const overhead = domain.calculateOperationOverheadCost({
      actualMinutes: '90.0000',
      hourlyRate: '1200.0000'
    });
    expect(overhead).toBe('1800.0000');

    const val = domain.calculateOutputValuation({
      order: {
        plannedQty: '10.0000',
        completedQty: '0.0000',
        scrapQty: '0.0000',
        actualMaterialCost: '8200.0000',
        actualOverheadCost: overhead
      },
      outputQuantity: '9.0000',
      wastageQuantity: '1.0000'
    });

    expect(val.scrapCost).toBe('1000.0000');
    expect(val.finishedGoodsTotalCost).toBe('9000.0000');
    expect(val.finishedGoodsUnitCost).toBe('1000.0000');
  });

  test('runs deterministic MRP netting across MO demand, sales demand, stock balances, safety stock & PO supply', () => {
    const plan = domain.computeMrpPlan({
      planningHorizonDays: 30,
      defaultLeadTimeDays: 7,
      asOfDate: '2026-12-26',
      items: [
        {
          productId: 'p-raw',
          productSku: 'RM-100',
          uomId: 'u-1',
          moDemandQty: '25.0000',
          salesDemandQty: '0.0000',
          onHandQty: '10.0000',
          reservedQty: '5.0000',
          incomingSupplyQty: '4.0000',
          safetyStockQty: '6.0000',
          unitCost: '500.0000',
          leadTimeDays: 5,
          hasActiveRouting: false,
          earliestRequiredDate: '2027-01-05'
        },
        {
          productId: 'p-fg',
          productSku: 'FG-200',
          uomId: 'u-1',
          moDemandQty: '0.0000',
          salesDemandQty: '12.0000',
          onHandQty: '2.0000',
          reservedQty: '0.0000',
          incomingSupplyQty: '0.0000',
          safetyStockQty: '0.0000',
          unitCost: '2500.0000',
          leadTimeDays: 3,
          hasActiveRouting: true,
          earliestRequiredDate: '2027-01-04'
        }
      ]
    });

    // p-raw: req=25+6=31, netAvail=5, incoming=4 -> shortage=22
    expect(plan.totalShortageItems).toBe(2);
    const fgSug = plan.suggestions.find((s) => s.productId === 'p-fg');
    const rmSug = plan.suggestions.find((s) => s.productId === 'p-raw');
    expect(fgSug.suggestionType).toBe('PRODUCTION_SUGGESTION');
    expect(fgSug.netRequirementQty).toBe('10.0000');
    expect(rmSug.suggestionType).toBe('PURCHASE_SUGGESTION');
    expect(rmSug.netRequirementQty).toBe('22.0000');
    expect(rmSug.estimatedTotalCost).toBe('11000.0000');
  });

  test('builds balanced PKR double-entry GL journals for material issue and completion/scrap/overhead', () => {
    const controlSettings = {
      rawMaterialAccountId: 'acc-rm',
      wipAccountId: 'acc-wip',
      finishedGoodsAccountId: 'acc-fg',
      overheadAbsorptionAccountId: 'acc-ovh',
      scrapVarianceAccountId: 'acc-scrap',
      autoPostGl: true
    };
    const issueLines = domain.buildMaterialIssueGlLines({
      order: { moNumber: 'MO-000001' },
      controlSettings,
      issuedTotalCost: '8200.0000'
    });
    expect(issueLines).toHaveLength(2);
    expect(issueLines[0].debitAmount).toBe('8200.0000');
    expect(issueLines[1].creditAmount).toBe('8200.0000');

    const compLines = domain.buildCompletionGlLines({
      order: { moNumber: 'MO-000001' },
      controlSettings,
      finishedGoodsTotalCost: '9000.0000',
      scrapCost: '1000.0000',
      overheadAbsorbed: '1800.0000'
    });
    const totalDr = compLines.reduce((s, l) => s + Number(l.debitAmount), 0);
    const totalCr = compLines.reduce((s, l) => s + Number(l.creditAmount), 0);
    expect(totalDr).toBe(10000);
    expect(totalCr).toBe(10000);
  });
});
