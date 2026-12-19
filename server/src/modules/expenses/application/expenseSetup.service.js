'use strict';

const { PERMISSIONS, ERROR_CODES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { ConflictError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeExpense, emitExpenseAudit } = require('./expenseSupport');

async function getControlSettings({ pool, tenantContext, tenantCache = null }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.findControlSettings(client, tenantContext.organizationId)
  );
}

async function upsertControlSettings({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CONFIG_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findControlSettings(client, orgId, true);
    if (existing) {
      assertVersion(existing.version, payload.expectedVersion, 'expense control settings');
    }

    const clearingAcct = await repo.findGlAccountById(
      client,
      orgId,
      payload.expenseClearingAccountId
    );
    domain.assertGlAccountValidForExpense(clearingAcct);

    const defExpAcct = await repo.findGlAccountById(client, orgId, payload.defaultExpenseAccountId);
    domain.assertGlAccountValidForExpense(defExpAcct, 'EXPENSE');

    const cashAcct = await repo.findGlAccountById(client, orgId, payload.cashClearingAccountId);
    domain.assertGlAccountValidForExpense(cashAcct, 'ASSET');

    if (payload.taxReceivableAccountId) {
      const taxAcct = await repo.findGlAccountById(client, orgId, payload.taxReceivableAccountId);
      domain.assertGlAccountValidForExpense(taxAcct);
    }
    if (payload.advancesAccountId) {
      const advAcct = await repo.findGlAccountById(client, orgId, payload.advancesAccountId);
      domain.assertGlAccountValidForExpense(advAcct, 'ASSET');
    }

    const saved = await repo.upsertControlSettings(client, {
      organizationId: orgId,
      ...payload,
      actorUserId: tenantContext.userId
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_CONTROL_SETTINGS_SAVED',
      entityType: 'expense_control_settings',
      auditEntityType: 'SETTINGS',
      entityId: saved.id,
      summary: `Configured Expense control accounts (${saved.default_currency}, autoPostGl=${saved.auto_post_gl}, blockOverLimit=${saved.block_over_limit}).`,
      previousState: existing,
      newState: saved,
      context
    });

    return saved;
  });
}

async function listCostCenters({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listCostCenters(client, tenantContext.organizationId, {
      activeOnly: query.activeOnly === true || query.activeOnly === 'true'
    })
  );
}

async function createCostCenter({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CONFIG_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const code = payload.code.trim().toUpperCase();
    const dup = await repo.findCostCenterByCode(client, orgId, code);
    if (dup) {
      throw new ConflictError(`Cost center code "${code}" already exists.`, ERROR_CODES.CONFLICT);
    }

    const created = await repo.insertCostCenter(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      departmentId: payload.departmentId || null,
      code,
      name: payload.name.trim(),
      costCenterType: payload.costCenterType || 'COST_CENTER',
      projectCode: payload.projectCode ? payload.projectCode.trim() : null,
      budgetLimit: payload.budgetLimit ?? null,
      currencyCode: payload.currencyCode || tenantContext.defaultCurrency || 'PKR',
      actorUserId: tenantContext.userId
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_COST_CENTER_CREATED',
      entityType: 'expense_cost_center',
      auditEntityType: 'COST_CENTER',
      entityId: created.id,
      documentNumber: created.code,
      summary: `Created expense ${created.cost_center_type} ${created.code} (${created.name}).`,
      newState: created,
      context
    });

    return created;
  });
}

async function updateCostCenter({
  pool,
  tenantContext,
  tenantCache = null,
  costCenterId,
  payload,
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CONFIG_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findCostCenterById(client, orgId, costCenterId, true);
    if (!existing) throw new NotFoundError('Expense cost center was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'cost center');

    const updated = await repo.updateCostCenter(client, orgId, existing.id, {
      ...payload,
      actorUserId: tenantContext.userId
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_COST_CENTER_UPDATED',
      entityType: 'expense_cost_center',
      auditEntityType: 'COST_CENTER',
      entityId: updated.id,
      documentNumber: updated.code,
      summary: `Updated expense cost center ${updated.code}.`,
      previousState: existing,
      newState: updated,
      context
    });

    return updated;
  });
}

async function listCategories({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listCategories(client, tenantContext.organizationId, {
      activeOnly: query.activeOnly === true || query.activeOnly === 'true'
    })
  );
}

async function createCategory({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CONFIG_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const code = payload.code.trim().toUpperCase();
    const dup = await repo.findCategoryByCode(client, orgId, code);
    if (dup) {
      throw new ConflictError(
        `Expense category code "${code}" already exists.`,
        ERROR_CODES.CONFLICT
      );
    }

    const glAccount = await repo.findGlAccountById(client, orgId, payload.glAccountId);
    domain.assertGlAccountValidForExpense(glAccount, 'EXPENSE');

    const created = await repo.insertCategory(client, {
      organizationId: orgId,
      code,
      name: payload.name.trim(),
      categoryType: payload.categoryType || 'OTHER',
      glAccountId: payload.glAccountId,
      maxAmountPerItem: payload.maxAmountPerItem ?? null,
      maxMonthlyAmount: payload.maxMonthlyAmount ?? null,
      requiresReceipt: payload.requiresReceipt !== false,
      mileageRatePerKm: payload.mileageRatePerKm ?? null,
      defaultTaxRatePct: payload.defaultTaxRatePct ?? 0,
      description: payload.description || null,
      actorUserId: tenantContext.userId
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_CATEGORY_CREATED',
      entityType: 'expense_category',
      auditEntityType: 'CATEGORY',
      entityId: created.id,
      documentNumber: created.code,
      summary: `Created expense category ${created.code} (${created.name}) -> GL ${glAccount.account_code}.`,
      newState: created,
      context
    });

    return created;
  });
}

async function updateCategory({
  pool,
  tenantContext,
  tenantCache = null,
  categoryId,
  payload,
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CONFIG_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findCategoryById(client, orgId, categoryId, true);
    if (!existing) throw new NotFoundError('Expense category was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'expense category');

    if (payload.glAccountId) {
      const glAccount = await repo.findGlAccountById(client, orgId, payload.glAccountId);
      domain.assertGlAccountValidForExpense(glAccount, 'EXPENSE');
    }

    const updated = await repo.updateCategory(client, orgId, existing.id, {
      ...payload,
      actorUserId: tenantContext.userId
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_CATEGORY_UPDATED',
      entityType: 'expense_category',
      auditEntityType: 'CATEGORY',
      entityId: updated.id,
      documentNumber: updated.code,
      summary: `Updated expense category ${updated.code}.`,
      previousState: existing,
      newState: updated,
      context
    });

    return updated;
  });
}

module.exports = {
  getControlSettings,
  upsertControlSettings,
  listCostCenters,
  createCostCenter,
  updateCostCenter,
  listCategories,
  createCategory,
  updateCategory
};
