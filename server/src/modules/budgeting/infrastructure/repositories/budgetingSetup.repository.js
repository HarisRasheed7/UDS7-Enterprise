'use strict';

async function listPolicies(client, organizationId, { activeOnly = false } = {}) {
  const where = ['organization_id = $1'];
  if (activeOnly) where.push('is_active = TRUE');
  const { rows } = await client.query(
    `SELECT * FROM budget_control_policies WHERE ${where.join(' AND ')} ORDER BY policy_code ASC`,
    [organizationId]
  );
  return rows;
}

async function findPolicyById(client, organizationId, policyId, forUpdate = false) {
  if (!policyId) return null;
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM budget_control_policies WHERE organization_id = $1 AND id = $2 ${lock}`,
    [organizationId, policyId]
  );
  return rows[0] || null;
}

async function findPolicyByCode(client, organizationId, policyCode) {
  const { rows } = await client.query(
    `SELECT * FROM budget_control_policies WHERE organization_id = $1 AND policy_code = $2`,
    [organizationId, policyCode]
  );
  return rows[0] || null;
}

async function findDefaultActivePolicy(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM budget_control_policies
     WHERE organization_id = $1 AND is_active = TRUE
     ORDER BY (CASE WHEN dimension_type = 'ORGANIZATION' THEN 0 ELSE 1 END), created_at ASC
     LIMIT 1`,
    [organizationId]
  );
  return rows[0] || null;
}

async function insertPolicy(client, data) {
  const { rows } = await client.query(
    `INSERT INTO budget_control_policies (
       organization_id, policy_code, name, dimension_type, enforcement_mode,
       warning_threshold_pct, block_threshold_pct, include_commitments,
       default_currency, description, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
     RETURNING *`,
    [
      data.organizationId,
      data.policyCode,
      data.name,
      data.dimensionType || 'ORGANIZATION',
      data.enforcementMode,
      data.warningThresholdPct ?? 80,
      data.blockThresholdPct ?? 100,
      data.includeCommitments !== false,
      data.defaultCurrency || 'PKR',
      data.description || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updatePolicy(client, organizationId, policyId, data) {
  const sets = ['updated_by = $3', 'version = version + 1'];
  const params = [organizationId, policyId, data.actorUserId || null];
  const map = {
    name: 'name',
    enforcementMode: 'enforcement_mode',
    warningThresholdPct: 'warning_threshold_pct',
    blockThresholdPct: 'block_threshold_pct',
    includeCommitments: 'include_commitments',
    isActive: 'is_active',
    description: 'description'
  };
  for (const [k, col] of Object.entries(map)) {
    if (data[k] !== undefined) {
      params.push(data[k]);
      sets.push(`${col} = $${params.length}`);
    }
  }
  const { rows } = await client.query(
    `UPDATE budget_control_policies SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    params
  );
  return rows[0];
}

async function insertBudget(client, data) {
  const { rows } = await client.query(
    `INSERT INTO budgets (
       organization_id, company_id, branch_id, department_id, cost_center_id,
       fiscal_year_id, control_policy_id, budget_code, name, budget_type,
       scope_type, project_code, start_date, end_date, currency_code, notes,
       created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $17)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.departmentId || null,
      data.costCenterId || null,
      data.fiscalYearId || null,
      data.controlPolicyId || null,
      data.budgetCode,
      data.name,
      data.budgetType || 'ANNUAL',
      data.scopeType || 'ORGANIZATION',
      data.projectCode || null,
      data.startDate,
      data.endDate,
      data.currencyCode || 'PKR',
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listBudgets(
  client,
  organizationId,
  { status = null, budgetType = null, scopeType = null, q = null, limit = 50, offset = 0 } = {}
) {
  const params = [organizationId];
  const where = ['b.organization_id = $1'];
  if (status) {
    params.push(status);
    where.push(`b.status = $${params.length}`);
  }
  if (budgetType) {
    params.push(budgetType);
    where.push(`b.budget_type = $${params.length}`);
  }
  if (scopeType) {
    params.push(scopeType);
    where.push(`b.scope_type = $${params.length}`);
  }
  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    where.push(
      `(LOWER(b.budget_code) LIKE $${params.length} OR LOWER(b.name) LIKE $${params.length})`
    );
  }
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT b.*,
            v.version_number AS active_version_number,
            v.version_label AS active_version_label,
            v.total_allocated AS active_total_allocated,
            v.status AS active_version_status,
            p.enforcement_mode AS policy_enforcement_mode
     FROM budgets b
     LEFT JOIN budget_versions v
       ON v.organization_id = b.organization_id AND v.id = b.active_version_id
     LEFT JOIN budget_control_policies p
       ON p.organization_id = b.organization_id AND p.id = b.control_policy_id
     WHERE ${where.join(' AND ')}
     ORDER BY b.start_date DESC, b.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function findBudgetById(client, organizationId, budgetId, forUpdate = false) {
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM budgets WHERE organization_id = $1 AND id = $2 ${lock}`,
    [organizationId, budgetId]
  );
  return rows[0] || null;
}

async function findBudgetByCode(client, organizationId, budgetCode) {
  const { rows } = await client.query(
    `SELECT * FROM budgets WHERE organization_id = $1 AND budget_code = $2`,
    [organizationId, budgetCode]
  );
  return rows[0] || null;
}

async function updateBudgetLifecycle(
  client,
  organizationId,
  budgetId,
  { status, activeVersionId, actorUserId }
) {
  const sets = ['updated_by = $3', 'version = version + 1'];
  const params = [organizationId, budgetId, actorUserId || null];
  if (status !== undefined) {
    params.push(status);
    sets.push(`status = $${params.length}`);
  }
  if (activeVersionId !== undefined) {
    params.push(activeVersionId);
    sets.push(`active_version_id = $${params.length}`);
  }
  const { rows } = await client.query(
    `UPDATE budgets SET ${sets.join(', ')} WHERE organization_id = $1 AND id = $2 RETURNING *`,
    params
  );
  return rows[0];
}

async function insertBudgetVersion(client, data) {
  const { rows } = await client.query(
    `INSERT INTO budget_versions (
       organization_id, budget_id, version_number, version_label, version_kind,
       parent_version_id, revision_reason, currency_code, total_allocated, status,
       notes, idempotency_key, created_by, submitted_by, submitted_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING *`,
    [
      data.organizationId,
      data.budgetId,
      data.versionNumber,
      data.versionLabel,
      data.versionKind || 'BASELINE',
      data.parentVersionId || null,
      data.revisionReason || null,
      data.currencyCode || 'PKR',
      data.totalAllocated || '0.0000',
      data.status || 'DRAFT',
      data.notes || null,
      data.idempotencyKey || null,
      data.actorUserId || null,
      data.submittedBy || null,
      data.submittedAt || null
    ]
  );
  return rows[0];
}

async function findBudgetVersionById(client, organizationId, versionId, forUpdate = false) {
  if (!versionId) return null;
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM budget_versions WHERE organization_id = $1 AND id = $2 ${lock}`,
    [organizationId, versionId]
  );
  return rows[0] || null;
}

async function listVersionsForBudget(client, organizationId, budgetId) {
  const { rows } = await client.query(
    `SELECT * FROM budget_versions
     WHERE organization_id = $1 AND budget_id = $2
     ORDER BY version_number DESC`,
    [organizationId, budgetId]
  );
  return rows;
}

async function getNextVersionNumber(client, budgetId) {
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(version_number), 0)::int + 1 AS next_ver FROM budget_versions WHERE budget_id = $1`,
    [budgetId]
  );
  return Number(rows[0].next_ver);
}

async function insertAllocations(client, organizationId, budgetId, versionId, lines) {
  const out = [];
  for (const line of lines) {
    const { rows } = await client.query(
      `INSERT INTO budget_allocations (
         organization_id, budget_id, version_id, line_number,
         gl_account_id, fiscal_period_id, department_id, cost_center_id,
         project_code, period_start_date, period_end_date, allocated_amount, notes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [
        organizationId,
        budgetId,
        versionId,
        line.lineNumber,
        line.glAccountId || null,
        line.fiscalPeriodId || null,
        line.departmentId || null,
        line.costCenterId || null,
        line.projectCode || null,
        line.periodStartDate,
        line.periodEndDate,
        line.allocatedAmount,
        line.notes || null
      ]
    );
    out.push(rows[0]);
  }
  return out;
}

async function deleteAllocationsForVersion(client, organizationId, versionId) {
  await client.query(
    `DELETE FROM budget_allocations WHERE organization_id = $1 AND version_id = $2`,
    [organizationId, versionId]
  );
}

async function listAllocationsForVersion(client, organizationId, versionId) {
  const { rows } = await client.query(
    `SELECT a.*, g.account_code AS gl_account_code, g.name AS gl_account_name,
            cc.code AS cost_center_code, cc.name AS cost_center_name
     FROM budget_allocations a
     LEFT JOIN gl_accounts g ON g.organization_id = a.organization_id AND g.id = a.gl_account_id
     LEFT JOIN expense_cost_centers cc ON cc.organization_id = a.organization_id AND cc.id = a.cost_center_id
     WHERE a.organization_id = $1 AND a.version_id = $2
     ORDER BY a.line_number ASC`,
    [organizationId, versionId]
  );
  return rows;
}

async function updateBudgetVersionHeader(client, organizationId, versionId, data) {
  const { rows } = await client.query(
    `UPDATE budget_versions
     SET version_label = COALESCE($3, version_label),
         notes = COALESCE($4, notes),
         total_allocated = COALESCE($5, total_allocated),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      versionId,
      data.versionLabel ?? null,
      data.notes ?? null,
      data.totalAllocated ?? null
    ]
  );
  return rows[0];
}

async function transitionBudgetVersionStatus(client, organizationId, versionId, patch) {
  const sets = ['status = $3', 'version = version + 1'];
  const params = [organizationId, versionId, patch.status];
  const map = {
    submittedBy: 'submitted_by',
    submittedAt: 'submitted_at',
    approvedBy: 'approved_by',
    approvedAt: 'approved_at',
    rejectedBy: 'rejected_by',
    rejectedAt: 'rejected_at',
    decisionReason: 'decision_reason',
    activatedBy: 'activated_by',
    activatedAt: 'activated_at'
  };
  for (const [k, col] of Object.entries(map)) {
    if (patch[k] !== undefined) {
      params.push(patch[k]);
      sets.push(`${col} = $${params.length}`);
    }
  }
  const { rows } = await client.query(
    `UPDATE budget_versions SET ${sets.join(', ')} WHERE organization_id = $1 AND id = $2 RETURNING *`,
    params
  );
  return rows[0];
}

async function supersedeActiveVersionsForBudget(
  client,
  organizationId,
  budgetId,
  excludeVersionId
) {
  await client.query(
    `UPDATE budget_versions
     SET status = 'SUPERSEDED', version = version + 1
     WHERE organization_id = $1 AND budget_id = $2 AND status = 'ACTIVE' AND id <> $3`,
    [organizationId, budgetId, excludeVersionId]
  );
}

module.exports = {
  listPolicies,
  findPolicyById,
  findPolicyByCode,
  findDefaultActivePolicy,
  insertPolicy,
  updatePolicy,
  insertBudget,
  listBudgets,
  findBudgetById,
  findBudgetByCode,
  updateBudgetLifecycle,
  insertBudgetVersion,
  findBudgetVersionById,
  listVersionsForBudget,
  getNextVersionNumber,
  insertAllocations,
  deleteAllocationsForVersion,
  listAllocationsForVersion,
  updateBudgetVersionHeader,
  transitionBudgetVersionStatus,
  supersedeActiveVersionsForBudget
};
