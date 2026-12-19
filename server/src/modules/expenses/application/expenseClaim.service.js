'use strict';

const { PERMISSIONS, formatMoney, toDecimal } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError, ValidationError } = require('../../../utils/errors');
const accountingService = require('../../accounting/application/accounting.service');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeExpense,
  emitExpenseAudit,
  runWithExpenseIdempotency,
  toDateOnlyString
} = require('./expenseSupport');

async function loadPolicyEvaluationMapsInTx(
  client,
  orgId,
  lines,
  defaultCostCenterId = null,
  excludeClaimId = null
) {
  const categories = await repo.listCategories(client, orgId, { activeOnly: false });
  const categoriesById = new Map(categories.map((c) => [c.id, c]));

  const costCenters = await repo.listCostCenters(client, orgId, { activeOnly: false });
  const costCentersById = new Map(costCenters.map((cc) => [cc.id, cc]));

  const controlSettings = await repo.findControlSettings(client, orgId);

  const normalizedLines = lines.map((line) => ({
    ...line,
    costCenterId: line.costCenterId || defaultCostCenterId || null
  }));

  for (let i = 0; i < normalizedLines.length; i++) {
    const ln = normalizedLines[i];
    if (ln.receiptDocumentId) {
      const doc = await repo.findDocumentById(client, orgId, ln.receiptDocumentId);
      if (!doc) {
        throw new ValidationError(
          `Receipt document at line ${i + 1} was not found in this organization.`
        );
      }
    }
    if (ln.glAccountId) {
      const gl = await repo.findGlAccountById(client, orgId, ln.glAccountId);
      domain.assertGlAccountValidForExpense(gl, 'EXPENSE');
    }
  }

  const firstYearMonth = String(
    normalizedLines[0]?.expenseDate || new Date().toISOString().slice(0, 7)
  ).slice(0, 7);
  const monthlySpendByCategory = await repo.sumMonthlySpendByCategory(client, orgId, {
    yearMonth: firstYearMonth,
    excludeClaimId
  });

  return {
    normalizedLines,
    categoriesById,
    costCentersById,
    controlSettings,
    monthlySpendByCategory
  };
}

async function listClaims({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listClaims(client, tenantContext.organizationId, query)
  );
}

async function getClaimById({ pool, tenantContext, tenantCache = null, claimId }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const claim = await repo.findClaimById(client, orgId, claimId);
    if (!claim) throw new NotFoundError('Expense claim was not found.');
    const lines = await repo.listClaimLines(client, orgId, claim.id);
    const auditEvents = await repo.listExpenseAuditEvents(client, orgId, {
      entityType: 'CLAIM',
      entityId: claim.id
    });
    return { ...claim, lines, auditEvents };
  });
}

async function createClaim({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.idempotencyKey) {
      const existing = await repo.findClaimByIdempotencyKey(client, orgId, payload.idempotencyKey);
      if (existing) {
        const lines = await repo.listClaimLines(client, orgId, existing.id);
        return { ...existing, lines, replayed: true };
      }
    }

    const maps = await loadPolicyEvaluationMapsInTx(
      client,
      orgId,
      payload.lines,
      payload.costCenterId || null
    );
    const calc = domain.buildCalculatedClaimLines({
      lines: maps.normalizedLines,
      categoriesById: maps.categoriesById,
      costCentersById: maps.costCentersById,
      controlSettings: maps.controlSettings,
      monthlySpendByCategory: maps.monthlySpendByCategory
    });

    const currencyCode =
      payload.currencyCode ||
      maps.controlSettings?.default_currency ||
      tenantContext.defaultCurrency ||
      'PKR';
    const functionalCurrency =
      payload.functionalCurrency || maps.controlSettings?.default_currency || currencyCode;
    const exchangeRate = payload.exchangeRate || '1.00000000';
    const functionalTotalAmount = formatMoney(toDecimal(calc.totalAmount).times(exchangeRate));

    let advAppliedDec = toDecimal(payload.advanceAppliedAmount || '0');
    if (advAppliedDec.gt(toDecimal(calc.totalAmount))) {
      throw new BusinessRuleError(
        `Advance applied amount (${formatMoney(advAppliedDec)}) cannot exceed claim total (${calc.totalAmount}).`
      );
    }

    if (payload.advanceId) {
      const adv = await repo.findAdvanceById(client, orgId, payload.advanceId, true);
      if (!adv) throw new NotFoundError('Referenced employee advance was not found.');
      if (!['DISBURSED', 'PARTIALLY_SETTLED'].includes(adv.status)) {
        throw new BusinessRuleError(
          `Employee advance ${adv.advance_number} is ${adv.status} and cannot be applied.`
        );
      }
      if (advAppliedDec.eq(0)) {
        const autoApply = toDecimal(adv.unapplied_amount).lte(calc.totalAmount)
          ? toDecimal(adv.unapplied_amount)
          : toDecimal(calc.totalAmount);
        advAppliedDec = autoApply;
      } else if (advAppliedDec.gt(toDecimal(adv.unapplied_amount))) {
        throw new BusinessRuleError(
          `Advance applied (${formatMoney(advAppliedDec)}) exceeds unapplied balance (${adv.unapplied_amount}) of ${adv.advance_number}.`
        );
      }
      const nextSettled = formatMoney(toDecimal(adv.settled_amount).plus(advAppliedDec));
      const nextUnapplied = formatMoney(toDecimal(adv.unapplied_amount).minus(advAppliedDec));
      const nextAdvStatus = toDecimal(nextUnapplied).eq(0) ? 'SETTLED' : 'PARTIALLY_SETTLED';
      await repo.updateAdvanceSettlement(client, orgId, adv.id, {
        settledAmount: nextSettled,
        unappliedAmount: nextUnapplied,
        status: nextAdvStatus
      });
    }

    const reimbursableAmount = formatMoney(toDecimal(calc.totalAmount).minus(advAppliedDec));
    const claimNumber = await repo.allocateSequenceNumber(client, orgId, 'EXPENSE_CLAIM', 'EXP');
    const submitImmediately = payload.submitImmediately !== false;

    const claim = await repo.insertClaim(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      costCenterId: payload.costCenterId || null,
      advanceId: payload.advanceId || null,
      requesterUserId: payload.requesterUserId || tenantContext.userId,
      claimNumber,
      claimType: payload.claimType || 'EMPLOYEE_REIMBURSEMENT',
      claimDate: payload.claimDate,
      title: payload.title.trim(),
      projectCode: payload.projectCode || null,
      currencyCode,
      functionalCurrency,
      exchangeRate,
      netAmount: calc.netAmount,
      taxAmount: calc.taxAmount,
      totalAmount: calc.totalAmount,
      functionalTotalAmount,
      advanceAppliedAmount: formatMoney(advAppliedDec),
      reimbursableAmount,
      status: submitImmediately ? 'SUBMITTED' : 'DRAFT',
      notes: payload.notes || null,
      idempotencyKey: payload.idempotencyKey || null,
      actorUserId: tenantContext.userId,
      submittedBy: submitImmediately ? tenantContext.userId : null,
      submittedAt: submitImmediately ? new Date().toISOString() : null
    });

    const lines = await repo.insertClaimLines(client, orgId, claim.id, calc.lines);

    await emitExpenseAudit(client, tenantContext, {
      action: submitImmediately ? 'EXPENSE_CLAIM_SUBMITTED' : 'EXPENSE_CLAIM_DRAFTED',
      entityType: 'expense_claim',
      auditEntityType: 'CLAIM',
      entityId: claim.id,
      documentNumber: claim.claim_number,
      summary: `${submitImmediately ? 'Submitted' : 'Drafted'} expense claim ${claim.claim_number} (${claim.total_amount} ${claim.currency_code}).`,
      newState: claim,
      context
    });

    return { ...claim, lines, policyWarnings: calc.policyWarnings };
  });
}

async function updateClaim({
  pool,
  tenantContext,
  tenantCache = null,
  claimId,
  payload,
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findClaimById(client, orgId, claimId, true);
    if (!existing) throw new NotFoundError('Expense claim was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'expense claim');
    domain.assertClaimEditable(existing);

    const existingLines = await repo.listClaimLines(client, orgId, existing.id);
    const inputLines =
      payload.lines ||
      existingLines.map((l) => ({
        expenseDate: toDateOnlyString(l.expense_date),
        categoryId: l.category_id,
        costCenterId: l.cost_center_id,
        glAccountId: l.gl_account_id,
        description: l.description,
        merchantName: l.merchant_name,
        isMileage: l.is_mileage,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        taxRatePct: Number(l.tax_rate_pct),
        receiptDocumentId: l.receipt_document_id,
        receiptReference: l.receipt_reference,
        projectCode: l.project_code
      }));

    const costCenterId =
      payload.costCenterId !== undefined ? payload.costCenterId : existing.cost_center_id;
    const maps = await loadPolicyEvaluationMapsInTx(
      client,
      orgId,
      inputLines,
      costCenterId,
      existing.id
    );
    const calc = domain.buildCalculatedClaimLines({
      lines: maps.normalizedLines,
      categoriesById: maps.categoriesById,
      costCentersById: maps.costCentersById,
      controlSettings: maps.controlSettings,
      monthlySpendByCategory: maps.monthlySpendByCategory
    });

    const advAppliedDec =
      payload.advanceAppliedAmount !== undefined
        ? toDecimal(payload.advanceAppliedAmount)
        : toDecimal(existing.advance_applied_amount);
    if (advAppliedDec.gt(toDecimal(calc.totalAmount))) {
      throw new BusinessRuleError('Advance applied amount cannot exceed claim total.');
    }

    const functionalTotalAmount = formatMoney(
      toDecimal(calc.totalAmount).times(existing.exchange_rate || '1')
    );
    const reimbursableAmount = formatMoney(toDecimal(calc.totalAmount).minus(advAppliedDec));

    await repo.deleteClaimLines(client, orgId, existing.id);
    const lines = await repo.insertClaimLines(client, orgId, existing.id, calc.lines);
    const updated = await repo.updateClaimHeader(client, orgId, existing.id, {
      costCenterId,
      advanceId: payload.advanceId !== undefined ? payload.advanceId : existing.advance_id,
      claimDate: payload.claimDate || toDateOnlyString(existing.claim_date),
      title: payload.title !== undefined ? payload.title.trim() : existing.title,
      projectCode: payload.projectCode !== undefined ? payload.projectCode : existing.project_code,
      netAmount: calc.netAmount,
      taxAmount: calc.taxAmount,
      totalAmount: calc.totalAmount,
      functionalTotalAmount,
      advanceAppliedAmount: formatMoney(advAppliedDec),
      reimbursableAmount,
      notes: payload.notes !== undefined ? payload.notes : existing.notes
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_CLAIM_UPDATED',
      entityType: 'expense_claim',
      auditEntityType: 'CLAIM',
      entityId: updated.id,
      documentNumber: updated.claim_number,
      summary: `Updated expense claim ${updated.claim_number} (${updated.total_amount} ${updated.currency_code}).`,
      previousState: existing,
      newState: updated,
      context
    });

    return { ...updated, lines, policyWarnings: calc.policyWarnings };
  });
}

async function submitClaim({
  pool,
  tenantContext,
  tenantCache = null,
  claimId,
  payload = {},
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const claim = await repo.findClaimById(client, orgId, claimId, true);
    if (!claim) throw new NotFoundError('Expense claim was not found.');
    assertVersion(claim.version, payload.expectedVersion, 'expense claim');
    domain.assertClaimSubmittable(claim);

    const submitted = await repo.transitionClaimStatus(client, orgId, claim.id, {
      status: 'SUBMITTED',
      submittedBy: tenantContext.userId,
      submittedAt: new Date().toISOString()
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_CLAIM_SUBMITTED',
      entityType: 'expense_claim',
      auditEntityType: 'CLAIM',
      entityId: submitted.id,
      documentNumber: submitted.claim_number,
      summary: `Submitted expense claim ${submitted.claim_number} (rev ${submitted.revision_no}) for approval.`,
      previousState: claim,
      newState: submitted,
      context
    });

    return submitted;
  });
}

async function postClaimInTx(
  client,
  tenantContext,
  claim,
  { postingDate = null, context = {} } = {}
) {
  const orgId = tenantContext.organizationId;
  domain.assertClaimPostable(claim);

  const control = await repo.findControlSettings(client, orgId);
  if (!control) {
    throw new BusinessRuleError(
      'Expense control settings must be configured before posting expense claims to GL.'
    );
  }

  const lines = await repo.listClaimLines(client, orgId, claim.id);
  const glLines = domain.buildExpenseClaimPostingJournalLines({
    claim,
    lines,
    controlSettings: control
  });

  const postedJournal = await accountingService.postAutomatedEntryInTx(
    client,
    tenantContext,
    {
      companyId: claim.company_id || null,
      branchId: claim.branch_id || null,
      postingDate: postingDate || toDateOnlyString(claim.claim_date),
      sourceModule: 'EXPENSES',
      sourceDocumentType: 'EXPENSE_CLAIM',
      sourceDocumentId: claim.id,
      currencyCode: claim.currency_code,
      functionalCurrency: claim.functional_currency,
      exchangeRate: claim.exchange_rate,
      memo: `Expense Claim ${claim.claim_number}: ${claim.title}`,
      lines: glLines,
      idempotencyKey: `exp-claim-post-${claim.id}-rev${claim.revision_no}`
    },
    context
  );

  // Update cost center spend totals
  const costCenterAgg = new Map();
  for (const ln of lines) {
    const ccId = ln.cost_center_id || claim.cost_center_id;
    if (ccId) {
      costCenterAgg.set(ccId, (costCenterAgg.get(ccId) || toDecimal('0')).plus(ln.total_amount));
    }
  }
  for (const [ccId, delta] of costCenterAgg.entries()) {
    await repo.adjustCostCenterSpentAmount(client, orgId, ccId, formatMoney(delta));
  }

  const posted = await repo.transitionClaimStatus(client, orgId, claim.id, {
    status: 'POSTED',
    postedBy: tenantContext.userId,
    postedAt: new Date().toISOString(),
    glJournalEntryId: postedJournal.id
  });

  await emitExpenseAudit(client, tenantContext, {
    action: 'EXPENSE_CLAIM_POSTED',
    entityType: 'expense_claim',
    auditEntityType: 'CLAIM',
    entityId: posted.id,
    documentNumber: posted.claim_number,
    summary: `Posted expense claim ${posted.claim_number} to GL (${posted.total_amount} ${posted.currency_code}).`,
    previousState: claim,
    newState: posted,
    outboxEventType: 'finance.expenses.claim_posted',
    outboxPayload: {
      claimId: posted.id,
      claimNumber: posted.claim_number,
      totalAmount: posted.total_amount,
      glJournalEntryId: postedJournal.id
    },
    context
  });

  return posted;
}

async function decideClaim({
  pool,
  tenantContext,
  tenantCache = null,
  claimId,
  payload,
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CLAIM_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithExpenseIdempotency(client, tenantContext, {
      operationScope: 'EXPENSE_CLAIM_DECIDE',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { claimId, decision: payload.decision, reason: payload.reason || null },
      execute: async () => {
        const claim = await repo.findClaimById(client, orgId, claimId, true);
        if (!claim) throw new NotFoundError('Expense claim was not found.');
        assertVersion(claim.version, payload.expectedVersion, 'expense claim');
        domain.assertClaimDecidable(claim, tenantContext.userId, payload.decision);

        if (payload.decision === 'REJECT' || payload.decision === 'RETURN') {
          const targetStatus = payload.decision === 'REJECT' ? 'REJECTED' : 'RETURNED';
          const updated = await repo.transitionClaimStatus(client, orgId, claim.id, {
            status: targetStatus,
            rejectedBy: tenantContext.userId,
            rejectedAt: new Date().toISOString(),
            decisionReason: payload.reason || `${targetStatus} by approver.`
          });
          await emitExpenseAudit(client, tenantContext, {
            action: `EXPENSE_CLAIM_${targetStatus}`,
            entityType: 'expense_claim',
            auditEntityType: 'CLAIM',
            entityId: updated.id,
            documentNumber: updated.claim_number,
            summary: `${targetStatus} expense claim ${updated.claim_number}: ${updated.decision_reason}`,
            previousState: claim,
            newState: updated,
            context
          });
          return updated;
        }

        const approved = await repo.transitionClaimStatus(client, orgId, claim.id, {
          status: 'APPROVED',
          approvedBy: tenantContext.userId,
          approvedAt: new Date().toISOString(),
          decisionReason: payload.reason || null
        });

        await emitExpenseAudit(client, tenantContext, {
          action: 'EXPENSE_CLAIM_APPROVED',
          entityType: 'expense_claim',
          auditEntityType: 'CLAIM',
          entityId: approved.id,
          documentNumber: approved.claim_number,
          summary: `Approved expense claim ${approved.claim_number} (${approved.total_amount} ${approved.currency_code}).`,
          previousState: claim,
          newState: approved,
          context
        });

        const control = await repo.findControlSettings(client, orgId);
        if (control && control.auto_post_gl) {
          return postClaimInTx(client, tenantContext, approved, { context });
        }

        return approved;
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function recallForResubmission({
  pool,
  tenantContext,
  tenantCache = null,
  claimId,
  payload,
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const claim = await repo.findClaimById(client, orgId, claimId, true);
    if (!claim) throw new NotFoundError('Expense claim was not found.');
    assertVersion(claim.version, payload.expectedVersion, 'expense claim');
    domain.assertClaimRecallableForResubmit(claim);

    const recalled = await repo.transitionClaimStatus(client, orgId, claim.id, {
      status: 'RETURNED',
      revisionNo: Number(claim.revision_no || 1) + 1,
      approvedBy: null,
      approvedAt: null,
      decisionReason: `Recalled for resubmission: ${payload.reason}`
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_CLAIM_RECALLED',
      entityType: 'expense_claim',
      auditEntityType: 'CLAIM',
      entityId: recalled.id,
      documentNumber: recalled.claim_number,
      summary: `Recalled approved expense claim ${recalled.claim_number} for revision ${recalled.revision_no}: ${payload.reason}`,
      previousState: claim,
      newState: recalled,
      context
    });

    return recalled;
  });
}

async function postClaim({
  pool,
  tenantContext,
  tenantCache = null,
  claimId,
  payload = {},
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_POST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithExpenseIdempotency(client, tenantContext, {
      operationScope: 'EXPENSE_CLAIM_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { claimId, postingDate: payload.postingDate || null },
      execute: async () => {
        const claim = await repo.findClaimById(client, orgId, claimId, true);
        if (!claim) throw new NotFoundError('Expense claim was not found.');
        assertVersion(claim.version, payload.expectedVersion, 'expense claim');
        return postClaimInTx(client, tenantContext, claim, {
          postingDate: payload.postingDate || null,
          context
        });
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function reverseClaim({
  pool,
  tenantContext,
  tenantCache = null,
  claimId,
  payload,
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_REVERSE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const claim = await repo.findClaimById(client, orgId, claimId, true);
    if (!claim) throw new NotFoundError('Expense claim was not found.');
    assertVersion(claim.version, payload.expectedVersion, 'expense claim');

    if (claim.status !== 'POSTED') {
      throw new BusinessRuleError(
        `Only POSTED expense claims with zero active reimbursements can be reversed directly (claim ${claim.claim_number} is ${claim.status}).`
      );
    }
    if (toDecimal(claim.reimbursed_amount || '0').gt(0)) {
      throw new BusinessRuleError(
        `Expense claim ${claim.claim_number} has active reimbursements; reverse reimbursements before reversing the claim.`
      );
    }

    let reversalJournalEntryId = null;
    if (claim.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        claim.gl_journal_entry_id,
        {
          reversalPostingDate: payload.reversalDate || toDateOnlyString(claim.claim_date),
          reversalReason: `Reverse ${claim.claim_number}: ${payload.reversalReason}`,
          sourceModule: 'EXPENSES',
          sourceDocumentType: 'EXPENSE_CLAIM_REVERSAL',
          sourceDocumentId: claim.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const lines = await repo.listClaimLines(client, orgId, claim.id);
    const costCenterAgg = new Map();
    for (const ln of lines) {
      const ccId = ln.cost_center_id || claim.cost_center_id;
      if (ccId) {
        costCenterAgg.set(ccId, (costCenterAgg.get(ccId) || toDecimal('0')).plus(ln.total_amount));
      }
    }
    for (const [ccId, delta] of costCenterAgg.entries()) {
      await repo.adjustCostCenterSpentAmount(client, orgId, ccId, `-${formatMoney(delta)}`);
    }

    const reversed = await repo.transitionClaimStatus(client, orgId, claim.id, {
      status: 'REVERSED',
      reversedBy: tenantContext.userId,
      reversedAt: new Date().toISOString(),
      reversalReason: payload.reversalReason,
      reversalJournalEntryId
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_CLAIM_REVERSED',
      entityType: 'expense_claim',
      auditEntityType: 'CLAIM',
      entityId: reversed.id,
      documentNumber: reversed.claim_number,
      summary: `Reversed expense claim ${reversed.claim_number}: ${payload.reversalReason}`,
      previousState: claim,
      newState: reversed,
      context
    });

    return reversed;
  });
}

module.exports = {
  listClaims,
  getClaimById,
  createClaim,
  updateClaim,
  submitClaim,
  decideClaim,
  recallForResubmission,
  postClaim,
  reverseClaim,
  postClaimInTx
};
