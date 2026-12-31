'use strict';

const Decimal = require('decimal.js');
const { AppError } = require('../../../utils/errors');
const { ERROR_CODES, HTTP_STATUS } = require('@platform/shared');

function toDec(val, fallback = '0') {
  if (val === null || val === undefined || val === '') {
    return new Decimal(fallback);
  }
  return new Decimal(String(val));
}

function fmt4(val) {
  return new Decimal(val).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function addDaysIso(isoDate, days) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(days || 0)));
  return dt.toISOString().slice(0, 10);
}

function assertVersionMatch(currentVersion, expectedVersion, entityName = 'supply chain record') {
  if (expectedVersion === undefined || expectedVersion === null) return;
  if (Number(currentVersion) !== Number(expectedVersion)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.CONFLICT,
      message: `Stale version on ${entityName}: expected v${expectedVersion}, found v${currentVersion}.`
    });
  }
}

function computeEoqQty({
  annualDemandQty = '0',
  orderingCostPkr = '0',
  holdingCostRatePct = '0',
  unitCostPkr = '0'
}) {
  const D = toDec(annualDemandQty, '0');
  const S = toDec(orderingCostPkr, '0');
  const hRate = toDec(holdingCostRatePct, '0').div(100);
  const C = toDec(unitCostPkr, '0');
  const H = C.mul(hRate);

  if (D.lte(0) || S.lte(0) || H.lte(0)) {
    return '0.0000';
  }
  const eoq = D.mul(2).mul(S).div(H).sqrt();
  return fmt4(eoq);
}

function ceilToOrderMultiple(rawQty, multipleQty) {
  const q = toDec(rawQty);
  if (q.lte(0)) return '0.0000';
  const m = toDec(multipleQty, '1');
  if (m.lte(0)) return fmt4(q);
  const steps = q.div(m).ceil();
  return fmt4(steps.mul(m));
}

function evaluateReplenishmentPolicy({ policy, supplyDemandSnapshot, horizonStart }) {
  const onHand = toDec(supplyDemandSnapshot?.onHandQty || '0');
  const reserved = toDec(supplyDemandSnapshot?.reservedQty || '0');
  const incomingPo = toDec(supplyDemandSnapshot?.incomingPoQty || '0');
  const openDemand = toDec(supplyDemandSnapshot?.openDemandQty || '0');

  const available = onHand.minus(reserved);
  const netAvailable = available.plus(incomingPo).minus(openDemand);

  const minStock = toDec(policy.min_stock_qty || '0');
  const maxStock = toDec(policy.max_stock_qty || '0');
  const rop = toDec(policy.reorder_point_qty || '0');
  const safety = toDec(policy.safety_stock_qty || '0');
  const orderMultiple = toDec(policy.order_multiple_qty || '1');
  const unitCost = toDec(policy.unit_cost_pkr || policy.standard_cost || '0');

  if (orderMultiple.lte(0)) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `Policy ${policy.policy_code} has invalid orderMultipleQty (${orderMultiple.toFixed(4)}).`
    });
  }

  let triggerQty;
  if (policy.replenishment_method === 'MIN_MAX') {
    triggerQty = minStock;
  } else {
    triggerQty = Decimal.max(rop, safety);
  }

  const eoqQty = computeEoqQty({
    annualDemandQty: policy.annual_demand_qty,
    orderingCostPkr: policy.ordering_cost_pkr,
    holdingCostRatePct: policy.holding_cost_rate_pct,
    unitCostPkr: unitCost
  });

  if (netAvailable.gt(triggerQty)) {
    return {
      needsAction: false,
      actionType: 'NO_ACTION',
      onHandQty: fmt4(onHand),
      reservedQty: fmt4(reserved),
      incomingPoQty: fmt4(incomingPo),
      openDemandQty: fmt4(openDemand),
      netAvailableQty: fmt4(netAvailable),
      targetStockQty: fmt4(Decimal.max(maxStock, triggerQty)),
      recommendedQty: '0.0000',
      estimatedUnitCostPkr: fmt4(unitCost),
      estimatedTotalCostPkr: '0.0000',
      priority: 'LOW',
      suggestedOrderDate: horizonStart,
      expectedArrivalDate: addDaysIso(horizonStart, policy.lead_time_days),
      explanation: `Net available (${fmt4(netAvailable)}) exceeds trigger (${fmt4(triggerQty)}); no replenishment required.`,
      calculationBreakdown: {
        method: policy.replenishment_method,
        onHandQty: fmt4(onHand),
        reservedQty: fmt4(reserved),
        incomingPoQty: fmt4(incomingPo),
        openDemandQty: fmt4(openDemand),
        netAvailableQty: fmt4(netAvailable),
        triggerQty: fmt4(triggerQty),
        safetyStockQty: fmt4(safety),
        eoqQty
      }
    };
  }

  let targetStock = maxStock.gt(0) ? maxStock : triggerQty.plus(safety);
  if (targetStock.lte(netAvailable)) {
    targetStock = triggerQty.plus(safety).plus(new Decimal(1));
  }

  let rawOrderQty = targetStock.minus(netAvailable);
  if (policy.replenishment_method === 'EOQ' && toDec(eoqQty).gt(rawOrderQty)) {
    rawOrderQty = toDec(eoqQty);
  }
  const recommendedQty = ceilToOrderMultiple(rawOrderQty, orderMultiple);
  const estTotalCost = fmt4(toDec(recommendedQty).mul(unitCost));
  const actionType = policy.source_warehouse_id ? 'TRANSFER' : 'PURCHASE';

  let priority = 'NORMAL';
  if (available.lte(0) || netAvailable.lt(safety)) {
    priority = 'CRITICAL';
  } else if (triggerQty.gt(0) && netAvailable.lte(triggerQty.mul('0.5'))) {
    priority = 'HIGH';
  }

  const explanation =
    `[${policy.replenishment_method}] Net available (${fmt4(netAvailable)}) <= trigger (${fmt4(triggerQty)}). ` +
    `On-hand ${fmt4(onHand)} - reserved ${fmt4(reserved)} + incoming PO ${fmt4(incomingPo)} - demand ${fmt4(openDemand)}. ` +
    `Target ${fmt4(targetStock)}, rounded to multiple ${fmt4(orderMultiple)} -> recommend ${actionType} ${recommendedQty}.`;

  return {
    needsAction: true,
    actionType,
    onHandQty: fmt4(onHand),
    reservedQty: fmt4(reserved),
    incomingPoQty: fmt4(incomingPo),
    openDemandQty: fmt4(openDemand),
    netAvailableQty: fmt4(netAvailable),
    targetStockQty: fmt4(targetStock),
    recommendedQty,
    estimatedUnitCostPkr: fmt4(unitCost),
    estimatedTotalCostPkr: estTotalCost,
    priority,
    suggestedOrderDate: horizonStart,
    expectedArrivalDate: addDaysIso(horizonStart, policy.lead_time_days),
    explanation,
    calculationBreakdown: {
      method: policy.replenishment_method,
      onHandQty: fmt4(onHand),
      reservedQty: fmt4(reserved),
      incomingPoQty: fmt4(incomingPo),
      openDemandQty: fmt4(openDemand),
      netAvailableQty: fmt4(netAvailable),
      triggerQty: fmt4(triggerQty),
      targetStockQty: fmt4(targetStock),
      safetyStockQty: fmt4(safety),
      orderMultipleQty: fmt4(orderMultiple),
      eoqQty,
      rawOrderQty: fmt4(rawOrderQty),
      recommendedQty
    }
  };
}

function validateRunDecision({ run, decision, actorUserId }) {
  if (decision === 'SUBMIT') {
    if (run.status !== 'DRAFT') {
      throw new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
        message: `Run ${run.run_number} must be DRAFT to submit (currently '${run.status}').`
      });
    }
    return { nextRunStatus: 'PENDING_APPROVAL' };
  }

  if (decision === 'APPROVE') {
    if (!['DRAFT', 'PENDING_APPROVAL'].includes(run.status)) {
      throw new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
        message: `Run ${run.run_number} cannot be approved from status '${run.status}'.`
      });
    }
    const maker = run.submitted_by || run.created_by || null;
    if (maker && actorUserId && maker === actorUserId) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.SOD_VIOLATION,
        message:
          'SoD policy SOD_SCM_RECOMMENDATION_APPROVAL forbids planner from self-approving replenishment run.'
      });
    }
    return { nextRunStatus: 'APPROVED', nextRecStatus: 'APPROVED' };
  }

  if (decision === 'REJECT') {
    if (!['DRAFT', 'PENDING_APPROVAL'].includes(run.status)) {
      throw new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
        message: `Run ${run.run_number} cannot be rejected from status '${run.status}'.`
      });
    }
    return { nextRunStatus: 'REJECTED', nextRecStatus: 'REJECTED' };
  }

  if (decision === 'SUPERSEDE') {
    if (!['APPROVED', 'PARTIALLY_EXECUTED'].includes(run.status)) {
      throw new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
        message: `Run ${run.run_number} must be APPROVED or PARTIALLY_EXECUTED to supersede.`
      });
    }
    return { nextRunStatus: 'SUPERSEDED', nextRecStatus: 'CANCELLED' };
  }

  throw new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: `Unsupported run decision '${decision}'.`
  });
}

function validateRecommendationExecution({ run, recommendation }) {
  if (!['APPROVED', 'PARTIALLY_EXECUTED'].includes(run.status)) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Recommendations cannot execute before approval; run ${run.run_number} is '${run.status}'.`
    });
  }
  if (recommendation.status !== 'APPROVED') {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Recommendation ${recommendation.recommendation_number} is '${recommendation.status}' and cannot be converted.`
    });
  }
  if (toDec(recommendation.recommended_qty).lte(0) || recommendation.action_type === 'NO_ACTION') {
    throw new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `Recommendation ${recommendation.recommendation_number} has zero actionable quantity.`
    });
  }
}

module.exports = {
  assertVersionMatch,
  computeEoqQty,
  ceilToOrderMultiple,
  evaluateReplenishmentPolicy,
  validateRunDecision,
  validateRecommendationExecution
};
