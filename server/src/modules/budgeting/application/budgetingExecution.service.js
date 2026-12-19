'use strict';

const { PERMISSIONS, formatMoney, toDecimal } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  authorizeBudgeting,
  emitBudgetAudit,
  runWithBudgetIdempotency
} = require('./budgetingSupport');

async function resolvePolicyForBudget(client, orgId, budget) {
  if (budget.control_policy_id) {
    return repo.findPolicyById(client, orgId, budget.control_policy_id);
  }
  return repo.findDefaultActivePolicy(client, orgId);
}

async function computeBudgetVarianceInTx(
  client,
  orgId,
  budget,
  { versionId = null, asOfDate = null } = {}
) {
  const versions = await repo.listVersionsForBudget(client, orgId, budget.id);
  const targetVer =
    (versionId
      ? versions.find((v) => v.id === versionId)
      : versions.find((v) => v.id === budget.active_version_id) || versions[0]) || null;

  if (!targetVer) {
    throw new NotFoundError(`No budget version found for budget ${budget.budget_code}.`);
  }

  const allocations = await repo.listAllocationsForVersion(client, orgId, targetVer.id);
  const accountIds = [...new Set(allocations.map((a) => a.gl_account_id).filter(Boolean))];
  const costCenterIds = [...new Set(allocations.map((a) => a.cost_center_id).filter(Boolean))];
  if (budget.cost_center_id && !costCenterIds.includes(budget.cost_center_id)) {
    costCenterIds.push(budget.cost_center_id);
  }

  const startDate = domain.toDateOnlyString(budget.start_date);
  const effectiveAsOf = asOfDate || domain.toDateOnlyString(budget.end_date);

  const glActualByAccount = await repo.queryGlActualsByAccount(client, orgId, {
    accountIds,
    startDate,
    asOfDate: effectiveAsOf
  });
  const expenseActualByCostCenter = await repo.queryExpenseActualsByCostCenter(client, orgId, {
    costCenterIds,
    startDate,
    asOfDate: effectiveAsOf
  });
  const commitRows = await repo.summarizeCommitmentsForBudget(
    client,
    orgId,
    budget.id,
    targetVer.id
  );
  const policy = await resolvePolicyForBudget(client, orgId, budget);

  const commitmentsByAllocation = new Map();
  let unmatchedCommitments = toDecimal('0');

  for (const row of commitRows) {
    if (row.allocation_id) {
      commitmentsByAllocation.set(row.allocation_id, row.net_committed);
    } else {
      unmatchedCommitments = unmatchedCommitments.plus(row.net_committed || '0');
    }
  }

  return domain.buildActualVsBudgetVariance({
    budget,
    version: targetVer,
    allocations,
    glActualByAccount,
    expenseActualByCostCenter,
    commitmentsByAllocation,
    unmatchedCommitments: formatMoney(unmatchedCommitments),
    policy
  });
}

async function getVarianceAnalysis({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (query.budgetId) {
      const budget = await repo.findBudgetById(client, orgId, query.budgetId);
      if (!budget) throw new NotFoundError('Budget was not found.');
      return computeBudgetVarianceInTx(client, orgId, budget, {
        versionId: query.versionId || null,
        asOfDate: query.asOfDate || null
      });
    }

    const budgets = await repo.listBudgets(client, orgId, { status: 'ACTIVE', limit: 100 });
    const reports = [];
    for (const b of budgets) {
      const rep = await computeBudgetVarianceInTx(client, orgId, b, {
        asOfDate: query.asOfDate || null
      });
      reports.push(rep);
    }
    return { budgets: reports };
  });
}

async function exportVarianceCsv({
  pool,
  tenantContext,
  tenantCache = null,
  query = {},
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_EXPORT
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const budgets = query.budgetId
      ? [await repo.findBudgetById(client, orgId, query.budgetId)].filter(Boolean)
      : await repo.listBudgets(client, orgId, { status: 'ACTIVE', limit: 100 });

    if (query.budgetId && budgets.length === 0) {
      throw new NotFoundError('Budget was not found.');
    }

    const rows = [
      'budget_code,budget_name,version,currency,budgeted_amount,committed_amount,actual_amount,available_amount,absolute_variance,percentage_variance,utilization_pct,alert_level'
    ];
    for (const b of budgets) {
      const rep = await computeBudgetVarianceInTx(client, orgId, b, {
        versionId: query.versionId || null,
        asOfDate: query.asOfDate || null
      });
      const s = rep.summary;
      rows.push(
        [
          `"${rep.budgetCode}"`,
          `"${String(rep.budgetName).replace(/"/g, '""')}"`,
          `v${rep.versionNumber}`,
          rep.currencyCode,
          s.budgetedAmount,
          s.committedAmount,
          s.actualAmount,
          s.availableAmount,
          s.absoluteVariance,
          s.percentageVariance,
          s.utilizationPct,
          s.alertLevel
        ].join(',')
      );
    }

    await emitBudgetAudit(client, tenantContext, {
      action: 'BUDGET_VARIANCE_EXPORTED',
      entityType: 'budget_variance_export',
      auditEntityType: 'VARIANCE',
      entityId: budgets[0]?.id || orgId,
      summary: `Exported Actual-vs-Budget CSV across ${budgets.length} active budget(s).`,
      context
    });

    return {
      filename: `budget-variance-${new Date().toISOString().slice(0, 10)}.csv`,
      contentType: 'text/csv; charset=utf-8',
      csv: rows.join('\n')
    };
  });
}

function findMatchingAllocation(
  allocations,
  { glAccountId, costCenterId, projectCode, transactionDate }
) {
  return (
    allocations.find((a) => {
      if (a.gl_account_id && glAccountId && a.gl_account_id !== glAccountId) return false;
      if (a.cost_center_id && costCenterId && a.cost_center_id !== costCenterId) return false;
      if (a.project_code && projectCode && a.project_code !== projectCode) return false;
      const start = domain.toDateOnlyString(a.period_start_date);
      const end = domain.toDateOnlyString(a.period_end_date);
      return transactionDate >= start && transactionDate <= end;
    }) || null
  );
}

async function checkOrConsumeBudgetInTx(client, tenantContext, payload, context = {}) {
  const orgId = tenantContext.organizationId;
  const budget = await repo.findBudgetById(client, orgId, payload.budgetId, true);
  if (!budget) throw new NotFoundError('Budget was not found.');
  if (budget.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Budget ${budget.budget_code} is archived and cannot be consumed.`);
  }
  if (!budget.active_version_id) {
    throw new BusinessRuleError(
      `Budget ${budget.budget_code} does not have an active approved version.`
    );
  }

  const activeVer = await repo.findBudgetVersionById(client, orgId, budget.active_version_id);
  const allocations = await repo.listAllocationsForVersion(client, orgId, activeVer.id);
  const matchedAlloc = findMatchingAllocation(allocations, {
    glAccountId: payload.glAccountId || null,
    costCenterId: payload.costCenterId || null,
    projectCode: payload.projectCode || null,
    transactionDate: payload.transactionDate
  });

  const variance = await computeBudgetVarianceInTx(client, orgId, budget, {
    versionId: activeVer.id,
    asOfDate: payload.transactionDate
  });
  const policy = await resolvePolicyForBudget(client, orgId, budget);

  let targetAllocated = variance.summary.budgetedAmount;
  let targetActual = variance.summary.actualAmount;
  let targetCommitted = variance.summary.committedAmount;

  if (matchedAlloc) {
    const matchedLine = variance.lines.find((l) => l.allocationId === matchedAlloc.id);
    if (matchedLine) {
      targetAllocated = matchedLine.budgetedAmount;
      targetActual = matchedLine.actualAmount;
      targetCommitted = matchedLine.committedAmount;
    }
  }

  const evaluation = domain.evaluateBudgetThreshold({
    allocatedAmount: targetAllocated,
    actualSpent: targetActual,
    committedAmount: targetCommitted,
    candidateAmount: payload.amount,
    eventType: payload.eventType || 'COMMITMENT',
    policy,
    throwOnBlock: payload.commit !== false
  });

  let consumptionRecord = null;
  if (payload.commit !== false || evaluation.policyOutcome === 'WARNED') {
    const consumptionNumber = await repo.allocateSequenceNumber(
      client,
      orgId,
      'BUDGET_CONSUMPTION',
      'BCP'
    );
    const eventType = payload.commit === false ? 'CHECK_WARN' : payload.eventType || 'COMMITMENT';
    const signedAmount = domain.signAmountForEvent(eventType, payload.amount);

    consumptionRecord = await repo.insertConsumption(client, {
      organizationId: orgId,
      budgetId: budget.id,
      versionId: activeVer.id,
      allocationId: matchedAlloc ? matchedAlloc.id : null,
      consumptionNumber,
      eventType,
      sourceModule: payload.sourceModule || 'PROCUREMENT',
      sourceDocumentType: payload.sourceDocumentType || 'PURCHASE_ORDER',
      sourceDocumentId: payload.sourceDocumentId || null,
      sourceDocumentNumber: payload.sourceDocumentNumber || null,
      glAccountId: payload.glAccountId || null,
      departmentId: payload.departmentId || null,
      costCenterId: payload.costCenterId || null,
      projectCode: payload.projectCode || null,
      transactionDate: payload.transactionDate,
      currencyCode: budget.currency_code,
      amount: payload.amount,
      signedAmount,
      policyOutcome: evaluation.policyOutcome,
      notes: payload.notes || null,
      idempotencyKey: payload.idempotencyKey || null,
      actorUserId: tenantContext.userId
    });

    await emitBudgetAudit(client, tenantContext, {
      action:
        evaluation.policyOutcome === 'WARNED'
          ? 'BUDGET_THRESHOLD_WARNING'
          : `BUDGET_${eventType}_RECORDED`,
      entityType: 'budget_consumption',
      auditEntityType: 'CONSUMPTION',
      entityId: consumptionRecord.id,
      documentNumber: consumptionRecord.consumption_number,
      summary: `Budget check ${consumptionRecord.consumption_number} (${eventType} ${payload.amount} ${budget.currency_code}): outcome=${evaluation.policyOutcome}, utilization=${evaluation.utilizationPct}%.`,
      newState: { evaluation, consumptionRecord },
      outboxEventType:
        evaluation.policyOutcome === 'WARNED'
          ? 'finance.budgeting.threshold_warning'
          : 'finance.budgeting.consumed',
      outboxPayload: {
        budgetId: budget.id,
        consumptionId: consumptionRecord.id,
        utilizationPct: evaluation.utilizationPct,
        policyOutcome: evaluation.policyOutcome
      },
      context
    });
  }

  return {
    budgetId: budget.id,
    budgetCode: budget.budget_code,
    versionId: activeVer.id,
    matchedAllocationId: matchedAlloc ? matchedAlloc.id : null,
    evaluation,
    consumption: consumptionRecord
  };
}

async function checkOrConsumeBudget({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_CONSUME
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { replayed, data } = await runWithBudgetIdempotency(client, tenantContext, {
      operationScope: 'BUDGET_CONSUME',
      idempotencyKey: payload.idempotencyKey || null,
      responseStatus: 200,
      requestPayload: {
        budgetId: payload.budgetId,
        amount: payload.amount,
        eventType: payload.eventType || 'COMMITMENT',
        commit: payload.commit !== false,
        sourceDocumentId: payload.sourceDocumentId || null
      },
      execute: () => checkOrConsumeBudgetInTx(client, tenantContext, payload, context)
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function listConsumptions({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listConsumptions(client, tenantContext.organizationId, query)
  );
}

async function listForecasts({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listForecasts(client, tenantContext.organizationId, query)
  );
}

async function createForecast({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_FORECAST_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const budget = await repo.findBudgetById(client, orgId, payload.budgetId);
    if (!budget) throw new NotFoundError('Budget was not found.');

    const versions = await repo.listVersionsForBudget(client, orgId, budget.id);
    const baseVer =
      (payload.baseVersionId
        ? versions.find((v) => v.id === payload.baseVersionId)
        : versions.find((v) => v.id === budget.active_version_id) || versions[0]) || null;
    if (!baseVer) throw new NotFoundError('Base budget version was not found.');

    const forecastCode = payload.forecastCode
      ? payload.forecastCode.trim().toUpperCase()
      : await repo.allocateSequenceNumber(client, orgId, 'BUDGET_FORECAST', 'BFC');

    const proj = domain.computeForecastProjection({
      baselineTotal: baseVer.total_allocated,
      growthAdjustmentPct: payload.growthAdjustmentPct ?? 0,
      costAdjustmentPct: payload.costAdjustmentPct ?? 0
    });

    const created = await repo.insertForecast(client, {
      organizationId: orgId,
      budgetId: budget.id,
      baseVersionId: baseVer.id,
      forecastCode,
      name: payload.name.trim(),
      scenarioType: payload.scenarioType || 'BASELINE',
      growthAdjustmentPct: payload.growthAdjustmentPct ?? 0,
      costAdjustmentPct: payload.costAdjustmentPct ?? 0,
      currencyCode: budget.currency_code,
      projectedTotal: proj.projectedTotal,
      varianceVsBudget: proj.varianceVsBudget,
      notes: payload.notes || null,
      actorUserId: tenantContext.userId
    });

    await emitBudgetAudit(client, tenantContext, {
      action: 'BUDGET_FORECAST_CREATED',
      entityType: 'budget_forecast',
      auditEntityType: 'FORECAST',
      entityId: created.id,
      documentNumber: created.forecast_code,
      summary: `Created ${created.scenario_type} forecast ${created.forecast_code} (${created.projected_total} ${created.currency_code}).`,
      newState: created,
      context
    });

    return created;
  });
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBudgetAuditEvents(client, tenantContext.organizationId, query)
  );
}

module.exports = {
  computeBudgetVarianceInTx,
  getVarianceAnalysis,
  exportVarianceCsv,
  checkOrConsumeBudgetInTx,
  checkOrConsumeBudget,
  listConsumptions,
  listForecasts,
  createForecast,
  listAuditEvents
};
