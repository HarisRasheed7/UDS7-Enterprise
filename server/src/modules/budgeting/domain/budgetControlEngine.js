'use strict';

const { ERROR_CODES, HTTP_STATUS, formatMoney, toDecimal } = require('@platform/shared');
const { AppError } = require('../../../utils/errors');

function signAmountForEvent(eventType, amount) {
  const dec = toDecimal(amount || '0');
  if (eventType === 'RELEASE' || eventType === 'REVERSAL') {
    return formatMoney(dec.negated());
  }
  if (eventType === 'CHECK_WARN') {
    return '0.0000';
  }
  return formatMoney(dec);
}

function evaluateBudgetThreshold({
  allocatedAmount,
  actualSpent = '0.0000',
  committedAmount = '0.0000',
  candidateAmount = '0.0000',
  eventType = 'COMMITMENT',
  policy = null,
  throwOnBlock = true
}) {
  const allocDec = toDecimal(allocatedAmount || '0');
  const actualDec = toDecimal(actualSpent || '0');
  const committedDec = toDecimal(committedAmount || '0');
  const candSignedDec = toDecimal(signAmountForEvent(eventType, candidateAmount));

  const includeCommitments = policy ? policy.include_commitments !== false : true;
  const baselineUsedDec = includeCommitments ? actualDec.plus(committedDec) : actualDec;
  const projectedUsedDec = baselineUsedDec.plus(candSignedDec);
  const availableBeforeDec = allocDec.minus(baselineUsedDec);
  const availableAfterDec = allocDec.minus(projectedUsedDec);

  const enforcementMode = policy?.enforcement_mode || 'NONE';
  const warnThresholdPct = policy ? Number(policy.warning_threshold_pct ?? 80) : 80;
  const blockThresholdPct = policy ? Number(policy.block_threshold_pct ?? 100) : 100;

  let projectedUtilizationPct = 0;
  if (allocDec.gt(0)) {
    projectedUtilizationPct = Number(projectedUsedDec.dividedBy(allocDec).times(100).toFixed(2));
  } else if (projectedUsedDec.gt(0)) {
    projectedUtilizationPct = 999.99;
  }

  let policyOutcome = 'ALLOWED';
  let alertLevel = 'NORMAL';
  let thresholdBreached = false;

  if (
    enforcementMode === 'BLOCK' &&
    projectedUtilizationPct > blockThresholdPct &&
    candSignedDec.gt(0)
  ) {
    policyOutcome = 'BLOCKED';
    alertLevel = 'CRITICAL_OVER_BUDGET';
    thresholdBreached = true;
    if (throwOnBlock) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.BUDGET_EXCEEDED,
        message: `Budget exceeded: projected utilization ${projectedUtilizationPct.toFixed(2)}% exceeds ${blockThresholdPct.toFixed(2)}% block threshold (Allocated ${formatMoney(allocDec)}, Used+Committed ${formatMoney(baselineUsedDec)}, Requested ${formatMoney(candSignedDec)}).`
      });
    }
  } else if (
    enforcementMode !== 'NONE' &&
    projectedUtilizationPct >= warnThresholdPct &&
    candSignedDec.gt(0)
  ) {
    policyOutcome = 'WARNED';
    alertLevel = projectedUtilizationPct > blockThresholdPct ? 'OVER_BUDGET_WARN' : 'WARNING';
    thresholdBreached = projectedUtilizationPct > blockThresholdPct;
  }

  return {
    enforcementMode,
    includeCommitments,
    allocatedAmount: formatMoney(allocDec),
    actualSpent: formatMoney(actualDec),
    committedAmount: formatMoney(committedDec),
    candidateSignedAmount: formatMoney(candSignedDec),
    baselineUsed: formatMoney(baselineUsedDec),
    projectedUsed: formatMoney(projectedUsedDec),
    availableBefore: formatMoney(availableBeforeDec),
    availableAfter: formatMoney(availableAfterDec),
    utilizationPct: projectedUtilizationPct,
    warningThresholdPct: warnThresholdPct,
    blockThresholdPct,
    policyOutcome,
    alertLevel,
    thresholdBreached
  };
}

function buildActualVsBudgetVariance({
  budget,
  version,
  allocations = [],
  glActualByAccount = new Map(),
  expenseActualByCostCenter = new Map(),
  commitmentsByAllocation = new Map(),
  unmatchedCommitments = '0.0000',
  policy = null
}) {
  const warnPct = policy ? Number(policy.warning_threshold_pct ?? 80) : 80;
  const blockPct = policy ? Number(policy.block_threshold_pct ?? 100) : 100;

  let totalBudgeted = toDecimal('0');
  let totalActual = toDecimal('0');
  let totalCommitted = toDecimal('0');
  const seenAccounts = new Set();
  const seenCostCenters = new Set();

  const lineBreakdown = allocations.map((alloc) => {
    const allocDec = toDecimal(alloc.allocated_amount || '0');
    let actualDec = toDecimal('0');

    if (alloc.gl_account_id && !seenAccounts.has(alloc.gl_account_id)) {
      actualDec = actualDec.plus(glActualByAccount.get(alloc.gl_account_id) || '0');
      seenAccounts.add(alloc.gl_account_id);
    } else if (alloc.cost_center_id && !seenCostCenters.has(alloc.cost_center_id)) {
      actualDec = actualDec.plus(expenseActualByCostCenter.get(alloc.cost_center_id) || '0');
      seenCostCenters.add(alloc.cost_center_id);
    }

    const committedDec = toDecimal(commitmentsByAllocation.get(alloc.id) || '0');
    const availableDec = allocDec.minus(actualDec).minus(committedDec);
    const absVarianceDec = actualDec.minus(allocDec);
    const pctVariance = allocDec.gt(0)
      ? Number(absVarianceDec.dividedBy(allocDec).times(100).toFixed(2))
      : actualDec.gt(0)
        ? 100
        : 0;
    const utilizationPct = allocDec.gt(0)
      ? Number(actualDec.plus(committedDec).dividedBy(allocDec).times(100).toFixed(2))
      : actualDec.plus(committedDec).gt(0)
        ? 100
        : 0;

    let alertLevel = 'NORMAL';
    if (utilizationPct > blockPct) alertLevel = 'CRITICAL_OVER_BUDGET';
    else if (utilizationPct >= warnPct) alertLevel = 'WARNING';

    totalBudgeted = totalBudgeted.plus(allocDec);
    totalActual = totalActual.plus(actualDec);
    totalCommitted = totalCommitted.plus(committedDec);

    return {
      allocationId: alloc.id,
      lineNumber: alloc.line_number,
      glAccountId: alloc.gl_account_id,
      glAccountCode: alloc.gl_account_code || null,
      costCenterId: alloc.cost_center_id,
      costCenterCode: alloc.cost_center_code || null,
      projectCode: alloc.project_code || null,
      periodStartDate: alloc.period_start_date,
      periodEndDate: alloc.period_end_date,
      budgetedAmount: formatMoney(allocDec),
      committedAmount: formatMoney(committedDec),
      actualAmount: formatMoney(actualDec),
      availableAmount: formatMoney(availableDec),
      absoluteVariance: formatMoney(absVarianceDec),
      percentageVariance: pctVariance,
      utilizationPct,
      alertLevel
    };
  });

  // Include budget-level commitments if not tied to a single allocation line
  totalCommitted = totalCommitted.plus(toDecimal(unmatchedCommitments || '0'));

  const totalAvailable = totalBudgeted.minus(totalActual).minus(totalCommitted);
  const absTotalVariance = totalActual.minus(totalBudgeted);
  const pctTotalVariance = totalBudgeted.gt(0)
    ? Number(absTotalVariance.dividedBy(totalBudgeted).times(100).toFixed(2))
    : totalActual.gt(0)
      ? 100
      : 0;
  const overallUtilizationPct = totalBudgeted.gt(0)
    ? Number(totalActual.plus(totalCommitted).dividedBy(totalBudgeted).times(100).toFixed(2))
    : totalActual.plus(totalCommitted).gt(0)
      ? 100
      : 0;

  let summaryAlertLevel = 'NORMAL';
  if (overallUtilizationPct > blockPct) summaryAlertLevel = 'CRITICAL_OVER_BUDGET';
  else if (overallUtilizationPct >= warnPct) summaryAlertLevel = 'WARNING';

  return {
    budgetId: budget.id,
    budgetCode: budget.budget_code,
    budgetName: budget.name,
    budgetType: budget.budget_type,
    scopeType: budget.scope_type,
    currencyCode: budget.currency_code || 'PKR',
    versionId: version.id,
    versionNumber: version.version_number,
    versionLabel: version.version_label,
    versionStatus: version.status,
    enforcementMode: policy?.enforcement_mode || 'NONE',
    warningThresholdPct: warnPct,
    blockThresholdPct: blockPct,
    summary: {
      budgetedAmount: formatMoney(totalBudgeted),
      committedAmount: formatMoney(totalCommitted),
      actualAmount: formatMoney(totalActual),
      availableAmount: formatMoney(totalAvailable),
      absoluteVariance: formatMoney(absTotalVariance),
      percentageVariance: pctTotalVariance,
      utilizationPct: overallUtilizationPct,
      overspent: totalActual.plus(totalCommitted).gt(totalBudgeted),
      alertLevel: summaryAlertLevel
    },
    lines: lineBreakdown
  };
}

module.exports = {
  signAmountForEvent,
  evaluateBudgetThreshold,
  buildActualVsBudgetVariance
};
