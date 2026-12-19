'use strict';

async function findControlSettings(client, organizationId, forUpdate = false) {
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM expense_control_settings WHERE organization_id = $1 ${lock}`,
    [organizationId]
  );
  return rows[0] || null;
}

async function upsertControlSettings(client, data) {
  const { rows } = await client.query(
    `INSERT INTO expense_control_settings (
       organization_id, expense_clearing_account_id, default_expense_account_id,
       tax_receivable_account_id, advances_account_id, cash_clearing_account_id,
       default_currency, require_receipt_above, auto_post_gl, block_over_limit, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (organization_id) DO UPDATE SET
       expense_clearing_account_id = EXCLUDED.expense_clearing_account_id,
       default_expense_account_id = EXCLUDED.default_expense_account_id,
       tax_receivable_account_id = EXCLUDED.tax_receivable_account_id,
       advances_account_id = EXCLUDED.advances_account_id,
       cash_clearing_account_id = EXCLUDED.cash_clearing_account_id,
       default_currency = EXCLUDED.default_currency,
       require_receipt_above = EXCLUDED.require_receipt_above,
       auto_post_gl = EXCLUDED.auto_post_gl,
       block_over_limit = EXCLUDED.block_over_limit,
       updated_by = EXCLUDED.updated_by,
       version = expense_control_settings.version + 1
     RETURNING *`,
    [
      data.organizationId,
      data.expenseClearingAccountId,
      data.defaultExpenseAccountId,
      data.taxReceivableAccountId || null,
      data.advancesAccountId || null,
      data.cashClearingAccountId,
      data.defaultCurrency || 'PKR',
      data.requireReceiptAbove || '1000.0000',
      data.autoPostGl !== false,
      data.blockOverLimit !== false,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listCostCenters(client, organizationId, { activeOnly = false } = {}) {
  const where = ['organization_id = $1'];
  if (activeOnly) where.push('is_active = TRUE');
  const { rows } = await client.query(
    `SELECT * FROM expense_cost_centers WHERE ${where.join(' AND ')} ORDER BY code ASC`,
    [organizationId]
  );
  return rows;
}

async function findCostCenterById(client, organizationId, costCenterId, forUpdate = false) {
  if (!costCenterId) return null;
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM expense_cost_centers WHERE organization_id = $1 AND id = $2 ${lock}`,
    [organizationId, costCenterId]
  );
  return rows[0] || null;
}

async function findCostCenterByCode(client, organizationId, code) {
  const { rows } = await client.query(
    `SELECT * FROM expense_cost_centers WHERE organization_id = $1 AND code = $2`,
    [organizationId, code]
  );
  return rows[0] || null;
}

async function insertCostCenter(client, data) {
  const { rows } = await client.query(
    `INSERT INTO expense_cost_centers (
       organization_id, company_id, branch_id, department_id,
       code, name, cost_center_type, project_code,
       budget_limit, currency_code, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.departmentId || null,
      data.code,
      data.name,
      data.costCenterType || 'COST_CENTER',
      data.projectCode || null,
      data.budgetLimit ?? null,
      data.currencyCode || 'PKR',
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateCostCenter(client, organizationId, id, data) {
  const sets = ['updated_by = $3', 'version = version + 1'];
  const params = [organizationId, id, data.actorUserId || null];
  if (data.name !== undefined) {
    params.push(data.name);
    sets.push(`name = $${params.length}`);
  }
  if (data.projectCode !== undefined) {
    params.push(data.projectCode);
    sets.push(`project_code = $${params.length}`);
  }
  if (data.budgetLimit !== undefined) {
    params.push(data.budgetLimit);
    sets.push(`budget_limit = $${params.length}`);
  }
  if (data.isActive !== undefined) {
    params.push(data.isActive);
    sets.push(`is_active = $${params.length}`);
  }
  const { rows } = await client.query(
    `UPDATE expense_cost_centers SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    params
  );
  return rows[0];
}

async function adjustCostCenterSpentAmount(client, organizationId, costCenterId, deltaAmount) {
  const { rows } = await client.query(
    `UPDATE expense_cost_centers
     SET spent_amount = GREATEST(0, spent_amount + $3::numeric(20, 4)),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, costCenterId, deltaAmount]
  );
  return rows[0] || null;
}

async function listCategories(client, organizationId, { activeOnly = false } = {}) {
  const where = ['c.organization_id = $1'];
  if (activeOnly) where.push('c.is_active = TRUE');
  const { rows } = await client.query(
    `SELECT c.*, g.account_code AS gl_account_code, g.name AS gl_account_name
     FROM expense_categories c
     INNER JOIN gl_accounts g
       ON g.organization_id = c.organization_id AND g.id = c.gl_account_id
     WHERE ${where.join(' AND ')}
     ORDER BY c.code ASC`,
    [organizationId]
  );
  return rows;
}

async function findCategoryById(client, organizationId, categoryId, forUpdate = false) {
  if (!categoryId) return null;
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM expense_categories WHERE organization_id = $1 AND id = $2 ${lock}`,
    [organizationId, categoryId]
  );
  return rows[0] || null;
}

async function findCategoryByCode(client, organizationId, code) {
  const { rows } = await client.query(
    `SELECT * FROM expense_categories WHERE organization_id = $1 AND code = $2`,
    [organizationId, code]
  );
  return rows[0] || null;
}

async function insertCategory(client, data) {
  const { rows } = await client.query(
    `INSERT INTO expense_categories (
       organization_id, code, name, category_type, gl_account_id,
       max_amount_per_item, max_monthly_amount, requires_receipt,
       mileage_rate_per_km, default_tax_rate_pct, description,
       created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
     RETURNING *`,
    [
      data.organizationId,
      data.code,
      data.name,
      data.categoryType || 'OTHER',
      data.glAccountId,
      data.maxAmountPerItem ?? null,
      data.maxMonthlyAmount ?? null,
      data.requiresReceipt !== false,
      data.mileageRatePerKm ?? null,
      data.defaultTaxRatePct ?? 0,
      data.description || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateCategory(client, organizationId, id, data) {
  const sets = ['updated_by = $3', 'version = version + 1'];
  const params = [organizationId, id, data.actorUserId || null];
  if (data.name !== undefined) {
    params.push(data.name);
    sets.push(`name = $${params.length}`);
  }
  if (data.glAccountId !== undefined) {
    params.push(data.glAccountId);
    sets.push(`gl_account_id = $${params.length}`);
  }
  if (data.maxAmountPerItem !== undefined) {
    params.push(data.maxAmountPerItem);
    sets.push(`max_amount_per_item = $${params.length}`);
  }
  if (data.maxMonthlyAmount !== undefined) {
    params.push(data.maxMonthlyAmount);
    sets.push(`max_monthly_amount = $${params.length}`);
  }
  if (data.requiresReceipt !== undefined) {
    params.push(data.requiresReceipt);
    sets.push(`requires_receipt = $${params.length}`);
  }
  if (data.mileageRatePerKm !== undefined) {
    params.push(data.mileageRatePerKm);
    sets.push(`mileage_rate_per_km = $${params.length}`);
  }
  if (data.defaultTaxRatePct !== undefined) {
    params.push(data.defaultTaxRatePct);
    sets.push(`default_tax_rate_pct = $${params.length}`);
  }
  if (data.isActive !== undefined) {
    params.push(data.isActive);
    sets.push(`is_active = $${params.length}`);
  }
  if (data.description !== undefined) {
    params.push(data.description);
    sets.push(`description = $${params.length}`);
  }
  const { rows } = await client.query(
    `UPDATE expense_categories SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    params
  );
  return rows[0];
}

async function sumMonthlySpendByCategory(
  client,
  organizationId,
  { yearMonth, excludeClaimId = null }
) {
  const params = [organizationId, `${yearMonth}%`];
  let excl = '';
  if (excludeClaimId) {
    params.push(excludeClaimId);
    excl = ` AND c.id <> $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT l.category_id, COALESCE(SUM(l.total_amount), 0)::numeric(20, 4) AS monthly_total
     FROM expense_claim_lines l
     INNER JOIN expense_claims c
       ON c.organization_id = l.organization_id AND c.id = l.claim_id
     WHERE l.organization_id = $1
       AND to_char(l.expense_date, 'YYYY-MM') LIKE $2
       AND c.status IN ('SUBMITTED', 'APPROVED', 'POSTED', 'REIMBURSED')${excl}
     GROUP BY l.category_id`,
    params
  );
  const out = new Map();
  for (const r of rows) {
    out.set(r.category_id, r.monthly_total);
  }
  return out;
}

module.exports = {
  findControlSettings,
  upsertControlSettings,
  listCostCenters,
  findCostCenterById,
  findCostCenterByCode,
  insertCostCenter,
  updateCostCenter,
  adjustCostCenterSpentAmount,
  listCategories,
  findCategoryById,
  findCategoryByCode,
  insertCategory,
  updateCategory,
  sumMonthlySpendByCategory
};
