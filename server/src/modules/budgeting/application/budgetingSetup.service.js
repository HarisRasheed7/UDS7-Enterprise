'use strict';

const { PERMISSIONS, ERROR_CODES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
  ValidationError
} = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeBudgeting,
  emitBudgetAudit,
  runWithBudgetIdempotency
} = require('./budgetingSupport');

async function validateAllocationRefsInTx(client, orgId, lines) {
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.glAccountId) {
      const gl = await repo.findGlAccountById(client, orgId, ln.glAccountId);
      if (!gl || gl.status !== 'ACTIVE') {
        throw new ValidationError(
          `Allocation line ${i + 1} references an invalid or inactive GL account.`
        );
      }
    }
    if (ln.costCenterId) {
      const cc = await repo.findCostCenterById(client, orgId, ln.costCenterId);
      if (!cc || !cc.is_active) {
        throw new ValidationError(
          `Allocation line ${i + 1} references an invalid or inactive cost center.`
        );
      }
    }
  }
}

async function listPolicies({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPolicies(client, tenantContext.organizationId, {
      activeOnly: query.activeOnly === true || query.activeOnly === 'true'
    })
  );
}

async function createPolicy({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_POLICY_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const code = payload.policyCode.trim().toUpperCase();
    const dup = await repo.findPolicyByCode(client, orgId, code);
    if (dup) {
      throw new ConflictError(
        `Budget control policy "${code}" already exists.`,
        ERROR_CODES.CONFLICT
      );
    }

    const created = await repo.insertPolicy(client, {
      organizationId: orgId,
      policyCode: code,
      name: payload.name.trim(),
      dimensionType: payload.dimensionType || 'ORGANIZATION',
      enforcementMode: payload.enforcementMode,
      warningThresholdPct: payload.warningThresholdPct ?? 80,
      blockThresholdPct: payload.blockThresholdPct ?? 100,
      includeCommitments: payload.includeCommitments !== false,
      defaultCurrency: payload.defaultCurrency || tenantContext.defaultCurrency || 'PKR',
      description: payload.description || null,
      actorUserId: tenantContext.userId
    });

    await emitBudgetAudit(client, tenantContext, {
      action: 'BUDGET_POLICY_CREATED',
      entityType: 'budget_control_policy',
      auditEntityType: 'POLICY',
      entityId: created.id,
      documentNumber: created.policy_code,
      summary: `Created budget policy ${created.policy_code} (${created.enforcement_mode}, warn=${created.warning_threshold_pct}%, block=${created.block_threshold_pct}%).`,
      newState: created,
      context
    });

    return created;
  });
}

async function updatePolicy({
  pool,
  tenantContext,
  tenantCache = null,
  policyId,
  payload,
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_POLICY_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findPolicyById(client, orgId, policyId, true);
    if (!existing) throw new NotFoundError('Budget control policy was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'budget control policy');

    const updated = await repo.updatePolicy(client, orgId, existing.id, {
      ...payload,
      actorUserId: tenantContext.userId
    });

    await emitBudgetAudit(client, tenantContext, {
      action: 'BUDGET_POLICY_UPDATED',
      entityType: 'budget_control_policy',
      auditEntityType: 'POLICY',
      entityId: updated.id,
      documentNumber: updated.policy_code,
      summary: `Updated budget control policy ${updated.policy_code} (mode=${updated.enforcement_mode}).`,
      previousState: existing,
      newState: updated,
      context
    });

    return updated;
  });
}

async function listBudgets({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBudgets(client, tenantContext.organizationId, query)
  );
}

async function getBudgetById({ pool, tenantContext, tenantCache = null, budgetId }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const budget = await repo.findBudgetById(client, orgId, budgetId);
    if (!budget) throw new NotFoundError('Budget was not found.');

    const versions = await repo.listVersionsForBudget(client, orgId, budget.id);
    const targetVersion =
      versions.find((v) => v.id === budget.active_version_id) || versions[0] || null;
    const allocations = targetVersion
      ? await repo.listAllocationsForVersion(client, orgId, targetVersion.id)
      : [];
    const auditEvents = await repo.listBudgetAuditEvents(client, orgId, {
      entityId: budget.id
    });

    return {
      ...budget,
      versions,
      currentVersion: targetVersion,
      allocations,
      auditEvents
    };
  });
}

async function createBudget({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithBudgetIdempotency(client, tenantContext, {
      operationScope: 'BUDGET_CREATE',
      idempotencyKey: payload.idempotencyKey || null,
      responseStatus: 201,
      requestPayload: {
        budgetCode: payload.budgetCode || null,
        name: payload.name,
        startDate: payload.startDate,
        endDate: payload.endDate
      },
      execute: async () => {
        const budgetCode = payload.budgetCode
          ? payload.budgetCode.trim().toUpperCase()
          : await repo.allocateSequenceNumber(client, orgId, 'BUDGET', 'BDG');

        const dup = await repo.findBudgetByCode(client, orgId, budgetCode);
        if (dup) {
          throw new ConflictError(
            `Budget code "${budgetCode}" already exists.`,
            ERROR_CODES.CONFLICT
          );
        }

        if (payload.controlPolicyId) {
          const pol = await repo.findPolicyById(client, orgId, payload.controlPolicyId);
          if (!pol || !pol.is_active) {
            throw new ValidationError('Referenced budget control policy is invalid or inactive.');
          }
        }

        await validateAllocationRefsInTx(client, orgId, payload.lines);
        const calc = domain.buildValidatedAllocations(payload.lines, {
          budgetStartDate: payload.startDate,
          budgetEndDate: payload.endDate
        });

        const currencyCode = payload.currencyCode || tenantContext.defaultCurrency || 'PKR';
        const budget = await repo.insertBudget(client, {
          organizationId: orgId,
          companyId: payload.companyId || tenantContext.companyId || null,
          branchId: payload.branchId || tenantContext.branchId || null,
          departmentId: payload.departmentId || null,
          costCenterId: payload.costCenterId || null,
          fiscalYearId: payload.fiscalYearId || null,
          controlPolicyId: payload.controlPolicyId || null,
          budgetCode,
          name: payload.name.trim(),
          budgetType: payload.budgetType || 'ANNUAL',
          scopeType: payload.scopeType || 'ORGANIZATION',
          projectCode: payload.projectCode ? payload.projectCode.trim() : null,
          startDate: payload.startDate,
          endDate: payload.endDate,
          currencyCode,
          notes: payload.notes || null,
          actorUserId: tenantContext.userId
        });

        const submitImmediately = Boolean(payload.submitImmediately);
        const version = await repo.insertBudgetVersion(client, {
          organizationId: orgId,
          budgetId: budget.id,
          versionNumber: 1,
          versionLabel: payload.versionLabel || 'Baseline v1',
          versionKind: 'BASELINE',
          currencyCode,
          totalAllocated: calc.totalAllocated,
          status: submitImmediately ? 'SUBMITTED' : 'DRAFT',
          notes: payload.notes || null,
          idempotencyKey: payload.idempotencyKey || null,
          actorUserId: tenantContext.userId,
          submittedBy: submitImmediately ? tenantContext.userId : null,
          submittedAt: submitImmediately ? new Date().toISOString() : null
        });

        const allocations = await repo.insertAllocations(
          client,
          orgId,
          budget.id,
          version.id,
          calc.lines
        );

        await emitBudgetAudit(client, tenantContext, {
          action: submitImmediately ? 'BUDGET_CREATED_AND_SUBMITTED' : 'BUDGET_CREATED',
          entityType: 'budget',
          auditEntityType: 'BUDGET',
          entityId: budget.id,
          documentNumber: budget.budget_code,
          summary: `Created budget ${budget.budget_code} (${budget.name}) v${version.version_number} allocating ${version.total_allocated} ${currencyCode}.`,
          newState: { budget, version },
          outboxEventType: 'finance.budgeting.created',
          outboxPayload: {
            budgetId: budget.id,
            budgetCode: budget.budget_code,
            versionId: version.id,
            totalAllocated: version.total_allocated
          },
          context
        });

        return { budget, version, allocations };
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function updateBudgetVersion({
  pool,
  tenantContext,
  tenantCache = null,
  versionId,
  payload,
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const version = await repo.findBudgetVersionById(client, orgId, versionId, true);
    if (!version) throw new NotFoundError('Budget version was not found.');
    assertVersion(version.version, payload.expectedVersion, 'budget version');
    domain.assertVersionEditable(version);

    const budget = await repo.findBudgetById(client, orgId, version.budget_id);
    let totalAllocated = version.total_allocated;
    let allocations = await repo.listAllocationsForVersion(client, orgId, version.id);

    if (payload.lines) {
      await validateAllocationRefsInTx(client, orgId, payload.lines);
      const calc = domain.buildValidatedAllocations(payload.lines, {
        budgetStartDate: budget.start_date,
        budgetEndDate: budget.end_date
      });
      await repo.deleteAllocationsForVersion(client, orgId, version.id);
      allocations = await repo.insertAllocations(client, orgId, budget.id, version.id, calc.lines);
      totalAllocated = calc.totalAllocated;
    }

    const updated = await repo.updateBudgetVersionHeader(client, orgId, version.id, {
      versionLabel: payload.versionLabel,
      notes: payload.notes,
      totalAllocated
    });

    await emitBudgetAudit(client, tenantContext, {
      action: 'BUDGET_VERSION_UPDATED',
      entityType: 'budget_version',
      auditEntityType: 'VERSION',
      entityId: updated.id,
      documentNumber: `${budget.budget_code}-v${updated.version_number}`,
      summary: `Updated draft budget ${budget.budget_code} v${updated.version_number} (${updated.total_allocated} ${updated.currency_code}).`,
      previousState: version,
      newState: updated,
      context
    });

    return { version: updated, allocations };
  });
}

async function createBudgetRevision({
  pool,
  tenantContext,
  tenantCache = null,
  budgetId,
  payload,
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const budget = await repo.findBudgetById(client, orgId, budgetId, true);
    if (!budget) throw new NotFoundError('Budget was not found.');

    const versions = await repo.listVersionsForBudget(client, orgId, budget.id);
    const sourceVersion =
      (payload.sourceVersionId
        ? versions.find((v) => v.id === payload.sourceVersionId)
        : versions.find((v) => v.id === budget.active_version_id) || versions[0]) || null;

    if (!sourceVersion) {
      throw new NotFoundError('Source budget version was not found.');
    }

    const nextNum = await repo.getNextVersionNumber(client, budget.id);
    let linesToInsert;
    let totalAllocated;

    if (payload.lines) {
      await validateAllocationRefsInTx(client, orgId, payload.lines);
      const calc = domain.buildValidatedAllocations(payload.lines, {
        budgetStartDate: budget.start_date,
        budgetEndDate: budget.end_date
      });
      linesToInsert = calc.lines;
      totalAllocated = calc.totalAllocated;
    } else {
      const existingAllocs = await repo.listAllocationsForVersion(client, orgId, sourceVersion.id);
      const calc = domain.buildValidatedAllocations(
        existingAllocs.map((a) => ({
          glAccountId: a.gl_account_id,
          fiscalPeriodId: a.fiscal_period_id,
          departmentId: a.department_id,
          costCenterId: a.cost_center_id,
          projectCode: a.project_code,
          periodStartDate: a.period_start_date,
          periodEndDate: a.period_end_date,
          allocatedAmount: a.allocated_amount,
          notes: a.notes
        })),
        { budgetStartDate: budget.start_date, budgetEndDate: budget.end_date }
      );
      linesToInsert = calc.lines;
      totalAllocated = calc.totalAllocated;
    }

    const rev = await repo.insertBudgetVersion(client, {
      organizationId: orgId,
      budgetId: budget.id,
      versionNumber: nextNum,
      versionLabel: payload.versionLabel || `Revision v${nextNum}`,
      versionKind: 'REVISION',
      parentVersionId: sourceVersion.id,
      revisionReason: payload.revisionReason,
      currencyCode: budget.currency_code,
      totalAllocated,
      status: 'DRAFT',
      idempotencyKey: payload.idempotencyKey || null,
      actorUserId: tenantContext.userId
    });

    const allocations = await repo.insertAllocations(
      client,
      orgId,
      budget.id,
      rev.id,
      linesToInsert
    );

    await emitBudgetAudit(client, tenantContext, {
      action: 'BUDGET_REVISION_CREATED',
      entityType: 'budget_version',
      auditEntityType: 'VERSION',
      entityId: rev.id,
      documentNumber: `${budget.budget_code}-v${rev.version_number}`,
      summary: `Created controlled revision ${budget.budget_code} v${rev.version_number} from v${sourceVersion.version_number}: ${payload.revisionReason}`,
      newState: rev,
      context
    });

    return { budget, version: rev, allocations };
  });
}

async function submitBudgetVersion({
  pool,
  tenantContext,
  tenantCache = null,
  versionId,
  payload = {},
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_SUBMIT
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const version = await repo.findBudgetVersionById(client, orgId, versionId, true);
    if (!version) throw new NotFoundError('Budget version was not found.');
    assertVersion(version.version, payload.expectedVersion, 'budget version');
    domain.assertVersionSubmittable(version);

    const submitted = await repo.transitionBudgetVersionStatus(client, orgId, version.id, {
      status: 'SUBMITTED',
      submittedBy: tenantContext.userId,
      submittedAt: new Date().toISOString()
    });

    await emitBudgetAudit(client, tenantContext, {
      action: 'BUDGET_VERSION_SUBMITTED',
      entityType: 'budget_version',
      auditEntityType: 'VERSION',
      entityId: submitted.id,
      summary: `Submitted budget version v${submitted.version_number} (${submitted.total_allocated} ${submitted.currency_code}) for approval.`,
      previousState: version,
      newState: submitted,
      outboxEventType: 'finance.budgeting.submitted',
      outboxPayload: { versionId: submitted.id, budgetId: submitted.budget_id },
      context
    });

    return submitted;
  });
}

async function decideBudgetVersion({
  pool,
  tenantContext,
  tenantCache = null,
  versionId,
  payload,
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithBudgetIdempotency(client, tenantContext, {
      operationScope: 'BUDGET_VERSION_DECIDE',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { versionId, decision: payload.decision, reason: payload.reason || null },
      execute: async () => {
        const version = await repo.findBudgetVersionById(client, orgId, versionId, true);
        if (!version) throw new NotFoundError('Budget version was not found.');
        assertVersion(version.version, payload.expectedVersion, 'budget version');
        domain.assertVersionDecidable(version, tenantContext.userId, payload.decision);

        const nextStatus =
          payload.decision === 'APPROVE'
            ? 'APPROVED'
            : payload.decision === 'REJECT'
              ? 'REJECTED'
              : 'RETURNED';

        const patch =
          nextStatus === 'APPROVED'
            ? {
                status: 'APPROVED',
                approvedBy: tenantContext.userId,
                approvedAt: new Date().toISOString(),
                decisionReason: payload.reason || null
              }
            : {
                status: nextStatus,
                rejectedBy: tenantContext.userId,
                rejectedAt: new Date().toISOString(),
                decisionReason: payload.reason || `${nextStatus} by budget approver.`
              };

        const decided = await repo.transitionBudgetVersionStatus(client, orgId, version.id, patch);

        await emitBudgetAudit(client, tenantContext, {
          action: `BUDGET_VERSION_${nextStatus}`,
          entityType: 'budget_version',
          auditEntityType: 'VERSION',
          entityId: decided.id,
          summary: `${nextStatus} budget version v${decided.version_number}.`,
          previousState: version,
          newState: decided,
          outboxEventType: `finance.budgeting.${nextStatus.toLowerCase()}`,
          outboxPayload: { versionId: decided.id, budgetId: decided.budget_id },
          context
        });

        return decided;
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function activateBudgetVersion({
  pool,
  tenantContext,
  tenantCache = null,
  versionId,
  payload = {},
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_ACTIVATE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const version = await repo.findBudgetVersionById(client, orgId, versionId, true);
    if (!version) throw new NotFoundError('Budget version was not found.');
    assertVersion(version.version, payload.expectedVersion, 'budget version');
    domain.assertVersionActivatable(version);

    const budget = await repo.findBudgetById(client, orgId, version.budget_id, true);
    if (budget.status !== 'ACTIVE') {
      throw new BusinessRuleError(
        `Cannot activate a version for archived budget ${budget.budget_code}.`
      );
    }

    await repo.supersedeActiveVersionsForBudget(client, orgId, budget.id, version.id);
    const activeVer = await repo.transitionBudgetVersionStatus(client, orgId, version.id, {
      status: 'ACTIVE',
      activatedBy: tenantContext.userId,
      activatedAt: new Date().toISOString()
    });

    const updatedBudget = await repo.updateBudgetLifecycle(client, orgId, budget.id, {
      activeVersionId: activeVer.id,
      actorUserId: tenantContext.userId
    });

    await emitBudgetAudit(client, tenantContext, {
      action: 'BUDGET_VERSION_ACTIVATED',
      entityType: 'budget',
      auditEntityType: 'BUDGET',
      entityId: budget.id,
      documentNumber: budget.budget_code,
      summary: `Activated budget ${budget.budget_code} version v${activeVer.version_number} (${activeVer.total_allocated} ${activeVer.currency_code}).`,
      newState: { budget: updatedBudget, version: activeVer },
      outboxEventType: 'finance.budgeting.activated',
      outboxPayload: { budgetId: budget.id, activeVersionId: activeVer.id },
      context
    });

    return { budget: updatedBudget, version: activeVer };
  });
}

async function archiveOrRestoreBudget({
  pool,
  tenantContext,
  tenantCache = null,
  budgetId,
  archive = true,
  payload = {},
  context = {}
}) {
  await authorizeBudgeting({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BUDGETING_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findBudgetById(client, orgId, budgetId, true);
    if (!existing) throw new NotFoundError('Budget was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'budget');

    const targetStatus = archive ? 'ARCHIVED' : 'ACTIVE';
    const updated = await repo.updateBudgetLifecycle(client, orgId, existing.id, {
      status: targetStatus,
      actorUserId: tenantContext.userId
    });

    await emitBudgetAudit(client, tenantContext, {
      action: archive ? 'BUDGET_ARCHIVED' : 'BUDGET_RESTORED',
      entityType: 'budget',
      auditEntityType: 'BUDGET',
      entityId: updated.id,
      documentNumber: updated.budget_code,
      summary: `${archive ? 'Archived' : 'Restored'} budget ${updated.budget_code}.`,
      previousState: existing,
      newState: updated,
      context
    });

    return updated;
  });
}

module.exports = {
  listPolicies,
  createPolicy,
  updatePolicy,
  listBudgets,
  getBudgetById,
  createBudget,
  updateBudgetVersion,
  createBudgetRevision,
  submitBudgetVersion,
  decideBudgetVersion,
  activateBudgetVersion,
  archiveOrRestoreBudget
};
