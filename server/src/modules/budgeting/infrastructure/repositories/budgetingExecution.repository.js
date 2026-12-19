'use strict';

async function insertConsumption(client, data) {
  const { rows } = await client.query(
    `INSERT INTO budget_consumptions (
       organization_id, budget_id, version_id, allocation_id, consumption_number,
       event_type, source_module, source_document_type, source_document_id,
       source_document_number, gl_account_id, department_id, cost_center_id,
       project_code, transaction_date, currency_code, amount, signed_amount,
       policy_outcome, notes, idempotency_key, actor_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
     RETURNING *`,
    [
      data.organizationId,
      data.budgetId,
      data.versionId,
      data.allocationId || null,
      data.consumptionNumber,
      data.eventType,
      data.sourceModule || 'BUDGETING',
      data.sourceDocumentType || 'MANUAL_CHECK',
      data.sourceDocumentId || null,
      data.sourceDocumentNumber || null,
      data.glAccountId || null,
      data.departmentId || null,
      data.costCenterId || null,
      data.projectCode || null,
      data.transactionDate,
      data.currencyCode || 'PKR',
      data.amount,
      data.signedAmount,
      data.policyOutcome || 'ALLOWED',
      data.notes || null,
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listConsumptions(
  client,
  organizationId,
  { budgetId = null, limit = 50, offset = 0 } = {}
) {
  const params = [organizationId];
  const where = ['c.organization_id = $1'];
  if (budgetId) {
    params.push(budgetId);
    where.push(`c.budget_id = $${params.length}`);
  }
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT c.*, b.budget_code, b.name AS budget_name
     FROM budget_consumptions c
     INNER JOIN budgets b ON b.organization_id = c.organization_id AND b.id = c.budget_id
     WHERE ${where.join(' AND ')}
     ORDER BY c.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function summarizeCommitmentsForBudget(client, organizationId, budgetId, versionId = null) {
  const params = [organizationId, budgetId];
  let verFilter = '';
  if (versionId) {
    params.push(versionId);
    verFilter = ` AND version_id = $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT allocation_id,
            COALESCE(SUM(CASE WHEN event_type IN ('COMMITMENT', 'RELEASE', 'REVERSAL') THEN signed_amount ELSE 0 END), 0)::numeric(20, 4) AS net_committed,
            COALESCE(SUM(CASE WHEN event_type = 'ACTUAL' THEN signed_amount ELSE 0 END), 0)::numeric(20, 4) AS ledger_actual_overrides
     FROM budget_consumptions
     WHERE organization_id = $1 AND budget_id = $2${verFilter}
     GROUP BY allocation_id`,
    params
  );
  return rows;
}

async function queryGlActualsByAccount(
  client,
  organizationId,
  { accountIds = [], startDate, asOfDate }
) {
  const out = new Map();
  if (!Array.isArray(accountIds) || accountIds.length === 0) return out;
  const { rows } = await client.query(
    `SELECT p.account_id,
            COALESCE(SUM(p.functional_debit - p.functional_credit), 0)::numeric(20, 4) AS net_actual
     FROM gl_ledger_postings p
     WHERE p.organization_id = $1
       AND p.account_id = ANY($2::uuid[])
       AND p.posting_date >= $3::date
       AND p.posting_date <= $4::date
     GROUP BY p.account_id`,
    [organizationId, accountIds, startDate, asOfDate]
  );
  for (const r of rows) {
    out.set(r.account_id, r.net_actual);
  }
  return out;
}

async function queryExpenseActualsByCostCenter(
  client,
  organizationId,
  { costCenterIds = [], startDate, asOfDate }
) {
  const out = new Map();
  if (!Array.isArray(costCenterIds) || costCenterIds.length === 0) return out;
  const { rows } = await client.query(
    `SELECT COALESCE(l.cost_center_id, c.cost_center_id) AS cost_center_id,
            COALESCE(SUM(l.total_amount), 0)::numeric(20, 4) AS total_spent
     FROM expense_claim_lines l
     INNER JOIN expense_claims c
       ON c.organization_id = l.organization_id AND c.id = l.claim_id
     WHERE l.organization_id = $1
       AND c.status IN ('POSTED', 'REIMBURSED')
       AND COALESCE(l.cost_center_id, c.cost_center_id) = ANY($2::uuid[])
       AND c.claim_date >= $3::date
       AND c.claim_date <= $4::date
     GROUP BY COALESCE(l.cost_center_id, c.cost_center_id)`,
    [organizationId, costCenterIds, startDate, asOfDate]
  );
  for (const r of rows) {
    out.set(r.cost_center_id, r.total_spent);
  }
  return out;
}

async function insertForecast(client, data) {
  const { rows } = await client.query(
    `INSERT INTO budget_forecasts (
       organization_id, budget_id, base_version_id, forecast_code, name,
       scenario_type, growth_adjustment_pct, cost_adjustment_pct,
       currency_code, projected_total, variance_vs_budget, notes, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING *`,
    [
      data.organizationId,
      data.budgetId,
      data.baseVersionId,
      data.forecastCode,
      data.name,
      data.scenarioType || 'BASELINE',
      data.growthAdjustmentPct ?? 0,
      data.costAdjustmentPct ?? 0,
      data.currencyCode || 'PKR',
      data.projectedTotal,
      data.varianceVsBudget,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listForecasts(client, organizationId, { budgetId = null } = {}) {
  const params = [organizationId];
  const where = ['f.organization_id = $1'];
  if (budgetId) {
    params.push(budgetId);
    where.push(`f.budget_id = $${params.length}`);
  }
  const { rows } = await client.query(
    `SELECT f.*, b.budget_code, b.name AS budget_name,
            v.version_number AS base_version_number, v.total_allocated AS baseline_total
     FROM budget_forecasts f
     INNER JOIN budgets b ON b.organization_id = f.organization_id AND b.id = f.budget_id
     INNER JOIN budget_versions v ON v.organization_id = f.organization_id AND v.id = f.base_version_id
     WHERE ${where.join(' AND ')}
     ORDER BY f.created_at DESC`,
    params
  );
  return rows;
}

module.exports = {
  insertConsumption,
  listConsumptions,
  summarizeCommitmentsForBudget,
  queryGlActualsByAccount,
  queryExpenseActualsByCostCenter,
  insertForecast,
  listForecasts
};
