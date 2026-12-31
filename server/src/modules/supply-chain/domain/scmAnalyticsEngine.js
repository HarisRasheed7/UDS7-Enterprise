'use strict';

const Decimal = require('decimal.js');

function clampPct(val) {
  const num = new Decimal(val).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  if (num.lt(0)) return '0.00';
  if (num.gt(100)) return '100.00';
  return num.toFixed(2);
}

function classifySupplierTier(scorePct) {
  const s = Number(scorePct);
  if (s >= 92) return 'STRATEGIC';
  if (s >= 82) return 'PREFERRED';
  if (s >= 70) return 'APPROVED';
  if (s >= 55) return 'WATCHLIST';
  return 'RESTRICTED';
}

function computeSupplierScorecard({
  totalPoCount = 0,
  totalReceiptCount = 0,
  onTimeCount = 0,
  totalOrderedQty = '0',
  totalReceivedQty = '0',
  totalQualityCount = 0,
  passedQualityCount = 0,
  avgLeadTimeDays = 0,
  promisedLeadTimeDays = 7,
  totalSpendPkr = '0'
}) {
  const otdRate =
    totalReceiptCount > 0
      ? clampPct(new Decimal(onTimeCount).div(totalReceiptCount).mul(100))
      : '100.00';

  const qualityRate =
    totalQualityCount > 0
      ? clampPct(new Decimal(passedQualityCount).div(totalQualityCount).mul(100))
      : '100.00';

  const fillRate = new Decimal(totalOrderedQty).gt(0)
    ? clampPct(new Decimal(totalReceivedQty).div(totalOrderedQty).mul(100))
    : '100.00';

  const avgLt = new Decimal(avgLeadTimeDays || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const promisedLt = new Decimal(promisedLeadTimeDays || 0).toDecimalPlaces(
    2,
    Decimal.ROUND_HALF_UP
  );
  const ltVariance = avgLt.minus(promisedLt).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  let leadTimeStability = new Decimal(100);
  if (ltVariance.gt(0) && promisedLt.gt(0)) {
    leadTimeStability = Decimal.max(
      new Decimal(0),
      new Decimal(100).minus(ltVariance.div(promisedLt).mul(50))
    );
  }

  // Weighted composite: OTD 35% + Quality 30% + Fill Rate 25% + Lead-Time Stability 10%
  const overall = new Decimal(otdRate)
    .mul('0.35')
    .plus(new Decimal(qualityRate).mul('0.30'))
    .plus(new Decimal(fillRate).mul('0.25'))
    .plus(leadTimeStability.mul('0.10'))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const overallScorePct = clampPct(overall);
  const performanceTier = classifySupplierTier(overallScorePct);

  return {
    totalPoCount: Number(totalPoCount || 0),
    totalReceiptCount: Number(totalReceiptCount || 0),
    onTimeDeliveryRatePct: otdRate,
    qualityPassRatePct: qualityRate,
    fillRatePct: fillRate,
    avgLeadTimeDays: avgLt.toFixed(2),
    promisedLeadTimeDays: promisedLt.toFixed(2),
    leadTimeVarianceDays: ltVariance.toFixed(2),
    totalSpendPkr: new Decimal(totalSpendPkr || 0)
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
      .toFixed(4),
    overallScorePct,
    performanceTier,
    metricsBreakdown: {
      weights: { onTime: 0.35, quality: 0.3, fillRate: 0.25, leadTimeStability: 0.1 },
      onTimeCount: Number(onTimeCount || 0),
      totalReceiptCount: Number(totalReceiptCount || 0),
      totalOrderedQty: String(totalOrderedQty),
      totalReceivedQty: String(totalReceivedQty),
      passedQualityCount: Number(passedQualityCount || 0),
      totalQualityCount: Number(totalQualityCount || 0),
      leadTimeStabilityScorePct: clampPct(leadTimeStability)
    }
  };
}

function detectSupplyRisks({
  policies = [],
  supplyDemandMap = new Map(),
  scorecards = [],
  leadTimeSpikeRatio = 1.3,
  minQualityPassRatePct = 90
}) {
  const candidates = [];

  for (const policy of policies) {
    const key = `${policy.product_id}|${policy.location_id}`;
    const snap = supplyDemandMap.get(key) || {
      onHandQty: '0',
      reservedQty: '0',
      incomingPoQty: '0',
      openDemandQty: '0'
    };
    const netAvail = new Decimal(snap.onHandQty)
      .minus(snap.reservedQty)
      .plus(snap.incomingPoQty)
      .minus(snap.openDemandQty);
    const safety = new Decimal(policy.safety_stock_qty || '0');

    if (netAvail.lte(safety)) {
      const gap = Decimal.max(new Decimal(1), safety.minus(netAvail));
      const unitCost = new Decimal(policy.unit_cost_pkr || '0');
      candidates.push({
        riskType: 'STOCKOUT_IMMINENT',
        severity: netAvail.lte(0) ? 'CRITICAL' : 'HIGH',
        productId: policy.product_id,
        supplierId: policy.preferred_supplier_id || null,
        locationId: policy.location_id,
        title: `Stockout risk for ${policy.product_sku || policy.product_id} at ${policy.location_code || policy.location_id}`,
        description: `Net available position (${netAvail.toFixed(4)}) is at or below safety stock (${safety.toFixed(4)}).`,
        mitigationPlan: 'Review replenishment recommendations and expedite purchase or transfer.',
        estimatedExposurePkr: gap.mul(unitCost).toDecimalPlaces(4).toFixed(4)
      });
    }
  }

  for (const sc of scorecards) {
    const promised = Number(sc.promised_lead_time_days || 0);
    const actual = Number(sc.avg_lead_time_days || 0);
    if (promised > 0 && actual > promised * leadTimeSpikeRatio) {
      candidates.push({
        riskType: 'LEAD_TIME_SPIKE',
        severity: actual > promised * 1.6 ? 'CRITICAL' : 'HIGH',
        productId: null,
        supplierId: sc.supplier_id,
        locationId: null,
        title: `Lead-time spike detected for supplier ${sc.supplier_code || sc.supplier_id}`,
        description: `Actual average lead time (${actual}d) exceeds promised (${promised}d) by > ${Math.round((leadTimeSpikeRatio - 1) * 100)}%.`,
        mitigationPlan: 'Increase safety stock buffer or qualify alternate supplier.',
        estimatedExposurePkr: '0.0000'
      });
    }

    if (Number(sc.quality_pass_rate_pct || 100) < minQualityPassRatePct) {
      candidates.push({
        riskType: 'SUPPLIER_QUALITY_DROP',
        severity: Number(sc.quality_pass_rate_pct) < 75 ? 'CRITICAL' : 'HIGH',
        productId: null,
        supplierId: sc.supplier_id,
        locationId: null,
        title: `Quality acceptance drop for supplier ${sc.supplier_code || sc.supplier_id}`,
        description: `Supplier quality pass rate dropped to ${sc.quality_pass_rate_pct}% (threshold ${minQualityPassRatePct}%).`,
        mitigationPlan: 'Enforce 100% incoming QC inspection and open CAPA review.',
        estimatedExposurePkr: '0.0000'
      });
    }
  }

  return candidates;
}

module.exports = {
  classifySupplierTier,
  computeSupplierScorecard,
  detectSupplyRisks
};
