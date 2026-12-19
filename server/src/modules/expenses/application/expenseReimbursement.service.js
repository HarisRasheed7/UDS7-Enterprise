'use strict';

const { PERMISSIONS, formatMoney, toDecimal } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const accountingService = require('../../accounting/application/accounting.service');
const bankingService = require('../../banking/application/banking.service');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeExpense,
  emitExpenseAudit,
  runWithExpenseIdempotency,
  toDateOnlyString
} = require('./expenseSupport');
const { postClaimInTx } = require('./expenseClaim.service');

async function listAdvances({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAdvances(client, tenantContext.organizationId, query)
  );
}

async function createAdvance({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_ADVANCE_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.idempotencyKey) {
      const existing = await repo.findAdvanceByIdempotencyKey(
        client,
        orgId,
        payload.idempotencyKey
      );
      if (existing) return { ...existing, replayed: true };
    }

    const control = await repo.findControlSettings(client, orgId);
    if (!control) {
      throw new BusinessRuleError(
        'Expense control settings must be configured before issuing employee advances.'
      );
    }

    const advAcctId = control.advances_account_id || control.expense_clearing_account_id;
    const currencyCode =
      payload.currencyCode || control.default_currency || tenantContext.defaultCurrency || 'PKR';
    const functionalCurrency = payload.functionalCurrency || currencyCode;
    const exchangeRate = payload.exchangeRate || '1.00000000';
    const advanceNumber = await repo.allocateSequenceNumber(
      client,
      orgId,
      'EXPENSE_ADVANCE',
      'EADV'
    );

    let bankTxId = null;
    let glJournalEntryId = null;

    if (payload.bankAccountId) {
      const bankTx = await bankingService.createAndPostLinkedBankMovementInTx(
        client,
        tenantContext,
        {
          bankAccountId: payload.bankAccountId,
          txType: 'DISBURSEMENT',
          direction: 'OUTFLOW',
          txDate: payload.advanceDate,
          currencyCode,
          functionalCurrency,
          exchangeRate,
          amount: payload.amount,
          offsetGlAccountId: advAcctId,
          referenceNumber: advanceNumber,
          description: `Employee expense advance ${advanceNumber}: ${payload.purpose}`
        },
        context
      );
      bankTxId = bankTx.id;
      glJournalEntryId = bankTx.gl_journal_entry_id;
    } else if (control.auto_post_gl) {
      const postedJournal = await accountingService.postAutomatedEntryInTx(
        client,
        tenantContext,
        {
          companyId: payload.companyId || null,
          branchId: payload.branchId || null,
          postingDate: payload.advanceDate,
          sourceModule: 'EXPENSES',
          sourceDocumentType: 'EXPENSE_ADVANCE',
          currencyCode,
          functionalCurrency,
          exchangeRate,
          memo: `Employee advance ${advanceNumber}: ${payload.purpose}`,
          lines: [
            {
              accountId: advAcctId,
              debitAmount: payload.amount,
              creditAmount: '0.0000',
              description: `Advance issued ${advanceNumber}`
            },
            {
              accountId: control.cash_clearing_account_id,
              debitAmount: '0.0000',
              creditAmount: payload.amount,
              description: `Advance disbursement clearing ${advanceNumber}`
            }
          ],
          idempotencyKey: `exp-adv-${advanceNumber}`
        },
        context
      );
      glJournalEntryId = postedJournal.id;
    }

    const advance = await repo.insertAdvance(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      costCenterId: payload.costCenterId || null,
      requesterUserId: payload.requesterUserId || tenantContext.userId,
      advanceNumber,
      advanceDate: payload.advanceDate,
      currencyCode,
      functionalCurrency,
      exchangeRate,
      amount: payload.amount,
      unappliedAmount: payload.amount,
      purpose: payload.purpose.trim(),
      bankAccountId: payload.bankAccountId || null,
      bankTxId,
      glJournalEntryId,
      status: 'DISBURSED',
      idempotencyKey: payload.idempotencyKey || null,
      actorUserId: tenantContext.userId,
      approvedBy: tenantContext.userId
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_ADVANCE_DISBURSED',
      entityType: 'expense_advance',
      auditEntityType: 'ADVANCE',
      entityId: advance.id,
      documentNumber: advance.advance_number,
      summary: `Issued employee advance ${advance.advance_number} (${advance.amount} ${advance.currency_code}).`,
      newState: advance,
      context
    });

    return advance;
  });
}

async function reverseAdvance({
  pool,
  tenantContext,
  tenantCache = null,
  advanceId,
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
    const adv = await repo.findAdvanceById(client, orgId, advanceId, true);
    if (!adv) throw new NotFoundError('Employee advance was not found.');
    assertVersion(adv.version, payload.expectedVersion, 'employee advance');
    if (adv.status !== 'DISBURSED' || toDecimal(adv.settled_amount).gt(0)) {
      throw new BusinessRuleError(
        `Advance ${adv.advance_number} cannot be reversed in status ${adv.status} or with settled amounts.`
      );
    }

    let reversalJournalEntryId = null;
    if (adv.bank_tx_id) {
      const revTx = await bankingService.reverseBankTransactionInTx(
        client,
        tenantContext,
        adv.bank_tx_id,
        {
          reversalDate: payload.reversalDate || toDateOnlyString(adv.advance_date),
          reversalReason: `Reverse advance ${adv.advance_number}: ${payload.reversalReason}`
        },
        context
      );
      reversalJournalEntryId = revTx.reversal_journal_entry_id || null;
    } else if (adv.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        adv.gl_journal_entry_id,
        {
          reversalPostingDate: payload.reversalDate || toDateOnlyString(adv.advance_date),
          reversalReason: `Reverse advance ${adv.advance_number}: ${payload.reversalReason}`,
          sourceModule: 'EXPENSES',
          sourceDocumentType: 'EXPENSE_ADVANCE_REVERSAL',
          sourceDocumentId: adv.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const reversed = await repo.reverseAdvanceRecord(client, orgId, adv.id, {
      reversedBy: tenantContext.userId,
      reversalReason: payload.reversalReason,
      reversalJournalEntryId
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_ADVANCE_REVERSED',
      entityType: 'expense_advance',
      auditEntityType: 'ADVANCE',
      entityId: reversed.id,
      documentNumber: reversed.advance_number,
      summary: `Reversed employee advance ${reversed.advance_number}: ${payload.reversalReason}`,
      previousState: adv,
      newState: reversed,
      context
    });

    return reversed;
  });
}

async function listReimbursements({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listReimbursements(client, tenantContext.organizationId, query)
  );
}

async function createReimbursement({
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
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_REIMBURSE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithExpenseIdempotency(client, tenantContext, {
      operationScope: 'EXPENSE_REIMBURSE',
      idempotencyKey: payload.idempotencyKey || null,
      responseStatus: 201,
      requestPayload: {
        claimId: payload.claimId,
        paymentDate: payload.paymentDate,
        amount: payload.amount || null,
        bankAccountId: payload.bankAccountId || null
      },
      execute: async () => {
        let claim = await repo.findClaimById(client, orgId, payload.claimId, true);
        if (!claim) throw new NotFoundError('Expense claim was not found.');

        const payCalc = domain.assertClaimReimbursable(
          claim,
          tenantContext.userId,
          payload.amount || null
        );

        const control = await repo.findControlSettings(client, orgId);
        if (!control) {
          throw new BusinessRuleError(
            'Expense control settings must be configured before releasing reimbursements.'
          );
        }

        if (claim.status === 'APPROVED' && !claim.gl_journal_entry_id) {
          claim = await postClaimInTx(client, tenantContext, claim, {
            postingDate: payload.paymentDate,
            context
          });
        }

        const currencyCode = payload.currencyCode || claim.currency_code || 'PKR';
        const functionalCurrency =
          payload.functionalCurrency || claim.functional_currency || currencyCode;
        const exchangeRate = payload.exchangeRate || claim.exchange_rate || '1.00000000';
        const functionalAmount = formatMoney(toDecimal(payCalc.payAmount).times(exchangeRate));
        const reimbursementNumber = await repo.allocateSequenceNumber(
          client,
          orgId,
          'EXPENSE_REIMB',
          'ERMB'
        );

        let bankTxId = null;
        let glJournalEntryId = null;

        if (payload.bankAccountId) {
          const bankTx = await bankingService.createAndPostLinkedBankMovementInTx(
            client,
            tenantContext,
            {
              bankAccountId: payload.bankAccountId,
              txType: 'DISBURSEMENT',
              direction: 'OUTFLOW',
              txDate: payload.paymentDate,
              currencyCode,
              functionalCurrency,
              exchangeRate,
              amount: payCalc.payAmount,
              offsetGlAccountId: control.expense_clearing_account_id,
              referenceNumber: payload.referenceNumber || reimbursementNumber,
              description: `Expense reimbursement ${reimbursementNumber} for claim ${claim.claim_number}`
            },
            context
          );
          bankTxId = bankTx.id;
          glJournalEntryId = bankTx.gl_journal_entry_id;
        } else if (control.auto_post_gl) {
          const postedJournal = await accountingService.postAutomatedEntryInTx(
            client,
            tenantContext,
            {
              companyId: claim.company_id || null,
              branchId: claim.branch_id || null,
              postingDate: payload.paymentDate,
              sourceModule: 'EXPENSES',
              sourceDocumentType: 'EXPENSE_REIMBURSEMENT',
              sourceDocumentId: claim.id,
              currencyCode,
              functionalCurrency,
              exchangeRate,
              memo: `Expense Reimbursement ${reimbursementNumber} for ${claim.claim_number}`,
              lines: [
                {
                  accountId: control.expense_clearing_account_id,
                  debitAmount: payCalc.payAmount,
                  creditAmount: '0.0000',
                  description: `Clear expense payable ${claim.claim_number}`
                },
                {
                  accountId: control.cash_clearing_account_id,
                  debitAmount: '0.0000',
                  creditAmount: payCalc.payAmount,
                  description: `Reimbursement disbursement ${reimbursementNumber}`
                }
              ],
              idempotencyKey: `exp-reimb-${reimbursementNumber}`
            },
            context
          );
          glJournalEntryId = postedJournal.id;
        }

        const reimbursement = await repo.insertReimbursement(client, {
          organizationId: orgId,
          companyId: claim.company_id || tenantContext.companyId || null,
          branchId: claim.branch_id || tenantContext.branchId || null,
          claimId: claim.id,
          requesterUserId: claim.requester_user_id,
          reimbursementNumber,
          paymentDate: payload.paymentDate,
          paymentMethod: payload.paymentMethod || 'BANK_TRANSFER',
          bankAccountId: payload.bankAccountId || null,
          referenceNumber: payload.referenceNumber || null,
          currencyCode,
          functionalCurrency,
          exchangeRate,
          amount: payCalc.payAmount,
          functionalAmount,
          bankTxId,
          glJournalEntryId,
          notes: payload.notes || null,
          idempotencyKey: payload.idempotencyKey || null,
          actorUserId: tenantContext.userId
        });

        const updatedClaim = await repo.transitionClaimStatus(client, orgId, claim.id, {
          status: payCalc.fullyReimbursed ? 'REIMBURSED' : claim.status,
          reimbursedAmount: payCalc.newReimbursedAmount
        });

        await emitExpenseAudit(client, tenantContext, {
          action: 'EXPENSE_REIMBURSEMENT_POSTED',
          entityType: 'expense_reimbursement',
          auditEntityType: 'REIMBURSEMENT',
          entityId: reimbursement.id,
          documentNumber: reimbursement.reimbursement_number,
          summary: `Released reimbursement ${reimbursement.reimbursement_number} (${reimbursement.amount} ${reimbursement.currency_code}) for claim ${claim.claim_number}.`,
          newState: reimbursement,
          outboxEventType: 'finance.expenses.reimbursed',
          outboxPayload: {
            reimbursementId: reimbursement.id,
            claimId: claim.id,
            amount: reimbursement.amount,
            bankTxId,
            glJournalEntryId
          },
          context
        });

        return { reimbursement, claim: updatedClaim };
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function reverseReimbursement({
  pool,
  tenantContext,
  tenantCache = null,
  reimbursementId,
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
    const reimb = await repo.findReimbursementById(client, orgId, reimbursementId, true);
    if (!reimb) throw new NotFoundError('Expense reimbursement was not found.');
    assertVersion(reimb.version, payload.expectedVersion, 'expense reimbursement');
    if (reimb.status !== 'POSTED') {
      throw new BusinessRuleError(
        `Expense reimbursement ${reimb.reimbursement_number} is already ${reimb.status}.`
      );
    }

    const claim = await repo.findClaimById(client, orgId, reimb.claim_id, true);

    let reversalJournalEntryId = null;
    if (reimb.bank_tx_id) {
      const revTx = await bankingService.reverseBankTransactionInTx(
        client,
        tenantContext,
        reimb.bank_tx_id,
        {
          reversalDate: payload.reversalDate || toDateOnlyString(reimb.payment_date),
          reversalReason: `Reverse reimbursement ${reimb.reimbursement_number}: ${payload.reversalReason}`
        },
        context
      );
      reversalJournalEntryId = revTx.reversal_journal_entry_id || null;
    } else if (reimb.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        reimb.gl_journal_entry_id,
        {
          reversalPostingDate: payload.reversalDate || toDateOnlyString(reimb.payment_date),
          reversalReason: `Reverse reimbursement ${reimb.reimbursement_number}: ${payload.reversalReason}`,
          sourceModule: 'EXPENSES',
          sourceDocumentType: 'EXPENSE_REIMBURSEMENT_REVERSAL',
          sourceDocumentId: reimb.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const reversedReimb = await repo.reverseReimbursementRecord(client, orgId, reimb.id, {
      reversedBy: tenantContext.userId,
      reversalReason: payload.reversalReason,
      reversalJournalEntryId
    });

    const nextReimbursed = formatMoney(
      toDecimal(claim.reimbursed_amount || '0').minus(reimb.amount)
    );
    const updatedClaim = await repo.transitionClaimStatus(client, orgId, claim.id, {
      status: 'POSTED',
      reimbursedAmount: toDecimal(nextReimbursed).lt(0) ? '0.0000' : nextReimbursed
    });

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_REIMBURSEMENT_REVERSED',
      entityType: 'expense_reimbursement',
      auditEntityType: 'REIMBURSEMENT',
      entityId: reversedReimb.id,
      documentNumber: reversedReimb.reimbursement_number,
      summary: `Reversed reimbursement ${reversedReimb.reimbursement_number} for ${claim.claim_number}: ${payload.reversalReason}`,
      previousState: reimb,
      newState: reversedReimb,
      context
    });

    return { reimbursement: reversedReimb, claim: updatedClaim };
  });
}

async function reconcileExpensesToGl({
  pool,
  tenantContext,
  tenantCache = null,
  query = {},
  context = {}
}) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const control = await repo.findControlSettings(client, orgId);
    if (!control) {
      throw new BusinessRuleError(
        'Expense control settings must be configured before reconciling Expense subledger to GL.'
      );
    }

    const summary = await repo.queryOpenExpenseClearingSummary(client, orgId);
    const glTotals = await accountingService.getControlAccountBalanceInTx(
      client,
      orgId,
      control.expense_clearing_account_id,
      { asOfDate: query.asOfDate }
    );

    const creditMinusDebit = toDecimal(glTotals?.functional_credit || '0').minus(
      glTotals?.functional_debit || '0'
    );
    const evalRes = domain.evaluateExpenseReconciliation({
      openClearingBalance: summary.open_clearing_balance,
      glControlBalance: formatMoney(creditMinusDebit)
    });

    const result = {
      asOfDate: query.asOfDate || new Date().toISOString().slice(0, 10),
      expenseClearingAccountCode: glTotals?.account_code || null,
      postedClaimCount: Number(summary.posted_claim_count || 0),
      totalPostedSpend: summary.total_posted_spend,
      totalReimbursed: summary.total_reimbursed,
      ...evalRes
    };

    await emitExpenseAudit(client, tenantContext, {
      action: 'EXPENSE_GL_RECONCILIATION_RUN',
      entityType: 'expense_control_settings',
      auditEntityType: 'SETTINGS',
      entityId: control.id,
      summary: `Expense-to-GL reconciliation: open=${result.subledgerOpenClearingBalance}, GL=${result.glControlBalance}, variance=${result.variance}, reconciled=${result.reconciled}.`,
      newState: result,
      context
    });

    return result;
  });
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeExpense({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_EXPENSES_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listExpenseAuditEvents(client, tenantContext.organizationId, query)
  );
}

module.exports = {
  listAdvances,
  createAdvance,
  reverseAdvance,
  listReimbursements,
  createReimbursement,
  reverseReimbursement,
  reconcileExpensesToGl,
  listAuditEvents
};
