'use strict';

const { ERROR_CODES, formatMoney, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');

function assertClaimEditable(claim) {
  if (!['DRAFT', 'RETURNED'].includes(claim.status)) {
    throw new BusinessRuleError(
      `Expense claim ${claim.claim_number} in status ${claim.status} cannot be edited directly; use recall-for-resubmission (approved) or formal reversal (posted).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
}

function assertClaimSubmittable(claim) {
  if (!['DRAFT', 'RETURNED'].includes(claim.status)) {
    throw new BusinessRuleError(
      `Expense claim ${claim.claim_number} cannot be submitted from status ${claim.status}.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
}

function assertClaimDecidable(claim, actorUserId, decision) {
  if (claim.status !== 'SUBMITTED') {
    throw new BusinessRuleError(
      `Expense claim ${claim.claim_number} must be SUBMITTED before ${decision} (current: ${claim.status}).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
  const submitterId = claim.submitted_by || claim.created_by || claim.requester_user_id;
  if (actorUserId && submitterId && String(submitterId) === String(actorUserId)) {
    throw new ForbiddenError(
      'Segregation of Duties violation: claim submitter/creator cannot decide on their own expense claim.',
      ERROR_CODES.FORBIDDEN
    );
  }
}

function assertClaimRecallableForResubmit(claim) {
  if (claim.status !== 'APPROVED') {
    throw new BusinessRuleError(
      `Only APPROVED unposted claims can be recalled for resubmission (claim ${claim.claim_number} is ${claim.status}).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
  if (claim.gl_journal_entry_id) {
    throw new BusinessRuleError(
      `Expense claim ${claim.claim_number} already has posted GL entry; use formal reversal instead of recall.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
}

function assertClaimPostable(claim) {
  if (claim.status !== 'APPROVED') {
    throw new BusinessRuleError(
      `Expense claim ${claim.claim_number} must be APPROVED before GL posting (current: ${claim.status}).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
  if (claim.gl_journal_entry_id) {
    throw new BusinessRuleError(
      `Expense claim ${claim.claim_number} is already posted to General Ledger.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
}

function assertClaimReimbursable(claim, actorUserId, requestedAmount = null) {
  if (!['APPROVED', 'POSTED'].includes(claim.status)) {
    throw new BusinessRuleError(
      `Expense claim ${claim.claim_number} must be APPROVED or POSTED to reimburse (current: ${claim.status}).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  const submitterId = claim.submitted_by || claim.created_by || claim.requester_user_id;
  if (actorUserId && submitterId && String(submitterId) === String(actorUserId)) {
    throw new ForbiddenError(
      'Segregation of Duties violation: expense claim submitter/requester cannot release own reimbursement.',
      ERROR_CODES.FORBIDDEN
    );
  }
  if (actorUserId && claim.approved_by && String(claim.approved_by) === String(actorUserId)) {
    throw new ForbiddenError(
      'Segregation of Duties violation: claim approver cannot release reimbursement for a claim they approved.',
      ERROR_CODES.FORBIDDEN
    );
  }

  const totalDue = toDecimal(claim.reimbursable_amount);
  const alreadyPaid = toDecimal(claim.reimbursed_amount || '0');
  const remaining = totalDue.minus(alreadyPaid);
  if (remaining.lte(0)) {
    throw new BusinessRuleError(
      `Expense claim ${claim.claim_number} has zero remaining reimbursable balance.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  const payDec = requestedAmount ? toDecimal(requestedAmount) : remaining;
  if (payDec.lte(0)) {
    throw new BusinessRuleError('Reimbursement amount must be strictly positive.');
  }
  if (payDec.gt(remaining)) {
    throw new BusinessRuleError(
      `Reimbursement amount (${formatMoney(payDec)}) exceeds remaining reimbursable balance (${formatMoney(remaining)}).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  return {
    payAmount: formatMoney(payDec),
    newReimbursedAmount: formatMoney(alreadyPaid.plus(payDec)),
    fullyReimbursed: alreadyPaid.plus(payDec).eq(totalDue)
  };
}

function buildExpenseClaimPostingJournalLines({ claim, lines, controlSettings }) {
  const journalLines = [];
  const expenseByAccount = new Map();
  let taxTotal = toDecimal('0');

  for (const line of lines) {
    const netDec = toDecimal(line.net_amount ?? line.netAmount);
    const taxDec = toDecimal(line.tax_amount ?? line.taxAmount ?? '0');
    const acctId =
      line.gl_account_id || line.glAccountId || controlSettings.default_expense_account_id;
    const taxAccountId = controlSettings.tax_receivable_account_id;

    if (taxDec.gt(0) && taxAccountId) {
      expenseByAccount.set(acctId, (expenseByAccount.get(acctId) || toDecimal('0')).plus(netDec));
      taxTotal = taxTotal.plus(taxDec);
    } else {
      expenseByAccount.set(
        acctId,
        (expenseByAccount.get(acctId) || toDecimal('0')).plus(netDec).plus(taxDec)
      );
    }
  }

  for (const [accountId, debitDec] of expenseByAccount.entries()) {
    if (debitDec.gt(0)) {
      journalLines.push({
        accountId,
        debitAmount: formatMoney(debitDec),
        creditAmount: '0.0000',
        description: `Expense ${claim.claim_number}: ${claim.title}`
      });
    }
  }

  if (taxTotal.gt(0) && controlSettings.tax_receivable_account_id) {
    journalLines.push({
      accountId: controlSettings.tax_receivable_account_id,
      debitAmount: formatMoney(taxTotal),
      creditAmount: '0.0000',
      description: `Input tax on expense ${claim.claim_number}`
    });
  }

  const advApplied = toDecimal(claim.advance_applied_amount || '0');
  const reimbursable = toDecimal(claim.reimbursable_amount || '0');

  if (advApplied.gt(0)) {
    const advAccountId =
      controlSettings.advances_account_id || controlSettings.expense_clearing_account_id;
    journalLines.push({
      accountId: advAccountId,
      debitAmount: '0.0000',
      creditAmount: formatMoney(advApplied),
      description: `Advance settlement applied on ${claim.claim_number}`
    });
  }

  if (reimbursable.gt(0)) {
    journalLines.push({
      accountId: controlSettings.expense_clearing_account_id,
      debitAmount: '0.0000',
      creditAmount: formatMoney(reimbursable),
      description: `Reimbursable expense payable for ${claim.claim_number}`
    });
  }

  return journalLines;
}

function evaluateExpenseReconciliation({ openClearingBalance, glControlBalance }) {
  const subDec = toDecimal(openClearingBalance || '0');
  const glDec = toDecimal(glControlBalance || '0');
  const variance = subDec.minus(glDec);
  return {
    subledgerOpenClearingBalance: formatMoney(subDec),
    glControlBalance: formatMoney(glDec),
    variance: formatMoney(variance),
    reconciled: variance.abs().lte(toDecimal('0.0001'))
  };
}

module.exports = {
  assertClaimEditable,
  assertClaimSubmittable,
  assertClaimDecidable,
  assertClaimRecallableForResubmit,
  assertClaimPostable,
  assertClaimReimbursable,
  buildExpenseClaimPostingJournalLines,
  evaluateExpenseReconciliation
};
