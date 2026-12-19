'use strict';

const { PERMISSIONS, ERROR_CODES, formatMoney, toDecimal } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError
} = require('../../../utils/errors');
const { accountingService } = require('../../accounting');
const { arService } = require('../../ar');
const { apService } = require('../../ap');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeBanking,
  emitBankingAudit,
  runWithBankingIdempotency
} = require('./bankingSupport');

async function resolveOffsetGlAccountInTx(
  client,
  orgId,
  { arReceiptId, apPaymentId, offsetGlAccountId }
) {
  if (offsetGlAccountId) return offsetGlAccountId;

  if (arReceiptId) {
    const receipt = await arService.getReceiptForBankingInTx(client, orgId, arReceiptId);
    if (!receipt) throw new NotFoundError('Referenced AR receipt was not found.');
    const arControl = await arService.getArControlForBankingInTx(client, orgId);
    if (receipt.deposit_account_id) return receipt.deposit_account_id;
    if (arControl?.cash_clearing_account_id) return arControl.cash_clearing_account_id;
  }

  if (apPaymentId) {
    const payment = await apService.getPaymentForBankingInTx(client, orgId, apPaymentId);
    if (!payment) throw new NotFoundError('Referenced AP payment was not found.');
    const apControl = await apService.getApControlForBankingInTx(client, orgId);
    if (payment.payment_account_id) return payment.payment_account_id;
    if (apControl?.cash_clearing_account_id) return apControl.cash_clearing_account_id;
  }

  return null;
}

async function listBankTransactions({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBankTransactions(client, tenantContext.organizationId, query)
  );
}

async function getBankTransactionById({ pool, tenantContext, tenantCache = null, txId }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const tx = await repo.findBankTransactionById(client, orgId, txId);
    if (!tx) throw new NotFoundError('Bank transaction was not found.');
    const auditEvents = await repo.listBankAuditEvents(client, orgId, {
      entityType: 'TRANSACTION',
      entityId: tx.id
    });
    return { ...tx, auditEvents };
  });
}

async function postBankTransactionInTx(client, tenantContext, tx, context = {}) {
  const orgId = tenantContext.organizationId;
  const account = await repo.findBankAccountById(client, orgId, tx.bank_account_id, true);
  if (!account) throw new NotFoundError('Cash/Bank account was not found.');
  if (!account.is_active) {
    throw new BusinessRuleError(`Cash/Bank account ${account.account_code} is inactive.`);
  }

  const resolvedOffsetId = await resolveOffsetGlAccountInTx(client, orgId, {
    arReceiptId: tx.ar_receipt_id,
    apPaymentId: tx.ap_payment_id,
    offsetGlAccountId: tx.offset_gl_account_id
  });

  const glLines = domain.buildBankTxGlLines({
    bankAccount: account,
    offsetGlAccountId: resolvedOffsetId,
    direction: tx.direction,
    amount: tx.amount,
    description: tx.description
  });

  const postedJournal = await accountingService.postAutomatedEntryInTx(
    client,
    tenantContext,
    {
      companyId: tx.company_id || account.company_id || null,
      branchId: tx.branch_id || account.branch_id || null,
      postingDate: domain.toDateOnlyString(tx.tx_date),
      sourceModule: 'BANKING',
      sourceDocumentType: `BANK_${tx.tx_type}`,
      sourceDocumentId: tx.id,
      currencyCode: tx.currency_code,
      functionalCurrency: tx.functional_currency,
      exchangeRate: tx.exchange_rate,
      memo: `Banking ${tx.tx_number}: ${tx.description}`,
      lines: glLines,
      idempotencyKey: `bank-tx-post-${tx.id}`
    },
    context
  );

  const nextBookBalance = domain.computeUpdatedAccountBookBalance({
    currentBookBalance: account.book_balance,
    direction: tx.direction,
    amount: tx.amount
  });
  await repo.updateBankAccountBalances(client, orgId, account.id, {
    bookBalance: nextBookBalance,
    actorUserId: tenantContext.userId
  });

  const posted = await repo.markBankTransactionPosted(client, orgId, tx.id, {
    glJournalEntryId: postedJournal.id,
    actorUserId: tenantContext.userId
  });

  await emitBankingAudit(client, tenantContext, {
    action: 'BANK_TX_POSTED',
    entityType: 'bank_transaction',
    auditEntityType: 'TRANSACTION',
    entityId: posted.id,
    documentNumber: posted.tx_number,
    summary: `Posted ${posted.tx_type} ${posted.tx_number} (${posted.direction} ${posted.amount} ${posted.currency_code}) -> Book balance ${nextBookBalance}.`,
    previousState: tx,
    newState: posted,
    outboxEventType: 'finance.banking.tx_posted',
    outboxPayload: {
      txId: posted.id,
      bankAccountId: posted.bank_account_id,
      direction: posted.direction,
      amount: posted.amount,
      glJournalEntryId: postedJournal.id
    },
    context
  });

  return { ...posted, bankBookBalance: nextBookBalance };
}

async function createBankTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_TX_CREATE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithBankingIdempotency(client, tenantContext, {
      operationScope: 'BANK_TX_CREATE',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: {
        bankAccountId: payload.bankAccountId,
        txType: payload.txType,
        txDate: payload.txDate,
        amount: payload.amount,
        referenceNumber: payload.referenceNumber || null,
        arReceiptId: payload.arReceiptId || null,
        apPaymentId: payload.apPaymentId || null
      },
      responseStatus: 201,
      execute: async () => {
        if (payload.idempotencyKey) {
          const existing = await repo.findBankTransactionByIdempotencyKey(
            client,
            orgId,
            payload.idempotencyKey
          );
          if (existing) return { ...existing, replayed: true };
        }

        const account = await repo.findBankAccountById(client, orgId, payload.bankAccountId);
        if (!account) throw new NotFoundError('Cash/Bank account was not found.');
        if (!account.is_active) {
          throw new BusinessRuleError(`Cash/Bank account ${account.account_code} is inactive.`);
        }

        const direction = domain.resolveTxDirection(payload.txType, payload.direction || null);
        const resolvedOffsetId = await resolveOffsetGlAccountInTx(client, orgId, {
          arReceiptId: payload.arReceiptId || null,
          apPaymentId: payload.apPaymentId || null,
          offsetGlAccountId: payload.offsetGlAccountId || null
        });

        const exchangeRate = payload.exchangeRate || '1.00000000';
        const functionalAmount = formatMoney(toDecimal(payload.amount).times(exchangeRate));
        const txNumber = await repo.allocateSequenceNumber(client, orgId, 'BANK_TX', 'BTX');
        const initialStatus = payload.submitForApproval === false ? 'DRAFT' : 'PENDING_APPROVAL';

        const created = await repo.insertBankTransaction(client, {
          organizationId: orgId,
          companyId: payload.companyId || account.company_id || tenantContext.companyId || null,
          branchId: payload.branchId || account.branch_id || tenantContext.branchId || null,
          bankAccountId: account.id,
          txNumber,
          txType: payload.txType,
          direction,
          txDate: payload.txDate,
          valueDate: payload.valueDate || payload.txDate,
          currencyCode: payload.currencyCode || account.currency_code || 'PKR',
          functionalCurrency:
            payload.functionalCurrency || payload.currencyCode || account.currency_code || 'PKR',
          exchangeRate,
          amount: payload.amount,
          functionalAmount,
          offsetGlAccountId: resolvedOffsetId,
          arReceiptId: payload.arReceiptId || null,
          apPaymentId: payload.apPaymentId || null,
          paymentInstrumentId: payload.paymentInstrumentId || null,
          referenceNumber: payload.referenceNumber || null,
          counterpartyName: payload.counterpartyName || null,
          description: payload.description,
          status: initialStatus,
          idempotencyKey: payload.idempotencyKey || null,
          actorUserId: tenantContext.userId
        });

        await emitBankingAudit(client, tenantContext, {
          action: 'BANK_TX_CREATED',
          entityType: 'bank_transaction',
          auditEntityType: 'TRANSACTION',
          entityId: created.id,
          documentNumber: created.tx_number,
          summary: `Prepared ${created.tx_type} ${created.tx_number} (${created.amount} ${created.currency_code}) [${created.status}].`,
          newState: created,
          context
        });

        return created;
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function approveAndPostBankTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  txId,
  payload = {},
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_TX_POST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithBankingIdempotency(client, tenantContext, {
      operationScope: 'BANK_TX_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { txId },
      execute: async () => {
        const tx = await repo.findBankTransactionById(client, orgId, txId, true);
        if (!tx) throw new NotFoundError('Bank transaction was not found.');
        assertVersion(tx.version, payload.expectedVersion, 'bank transaction');
        domain.assertTransactionTransitionAllowed(
          tx,
          ['DRAFT', 'PENDING_APPROVAL'],
          'approve and post'
        );
        domain.assertTxMakerCheckerSoD({
          actorUserId: tenantContext.userId,
          creatorUserId: tx.created_by
        });
        return postBankTransactionInTx(client, tenantContext, tx, context);
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function createAndPostLinkedBankMovementInTx(client, tenantContext, payload, context = {}) {
  const orgId = tenantContext.organizationId;
  const account = await repo.findBankAccountById(client, orgId, payload.bankAccountId, true);
  if (!account) throw new NotFoundError('Cash/Bank account was not found.');
  if (!account.is_active) {
    throw new BusinessRuleError(`Cash/Bank account ${account.account_code} is inactive.`);
  }

  const direction = domain.resolveTxDirection(
    payload.txType || 'DISBURSEMENT',
    payload.direction || 'OUTFLOW'
  );
  const exchangeRate = payload.exchangeRate || '1.00000000';
  const functionalAmount = formatMoney(toDecimal(payload.amount).times(exchangeRate));
  const txNumber = await repo.allocateSequenceNumber(client, orgId, 'BANK_TX', 'BTX');

  const draft = await repo.insertBankTransaction(client, {
    organizationId: orgId,
    companyId: payload.companyId || account.company_id || tenantContext.companyId || null,
    branchId: payload.branchId || account.branch_id || tenantContext.branchId || null,
    bankAccountId: account.id,
    txNumber,
    txType: payload.txType || 'DISBURSEMENT',
    direction,
    txDate: payload.txDate,
    valueDate: payload.valueDate || payload.txDate,
    currencyCode: payload.currencyCode || account.currency_code || 'PKR',
    functionalCurrency:
      payload.functionalCurrency || payload.currencyCode || account.currency_code || 'PKR',
    exchangeRate,
    amount: payload.amount,
    functionalAmount,
    offsetGlAccountId: payload.offsetGlAccountId,
    referenceNumber: payload.referenceNumber || null,
    counterpartyName: payload.counterpartyName || null,
    description: payload.description,
    status: 'PENDING_APPROVAL',
    idempotencyKey: payload.idempotencyKey || null,
    actorUserId: tenantContext.userId
  });

  return postBankTransactionInTx(client, tenantContext, draft, context);
}

async function reverseBankTransactionInTx(client, tenantContext, txId, payload = {}, context = {}) {
  const orgId = tenantContext.organizationId;
  const tx = await repo.findBankTransactionById(client, orgId, txId, true);
  if (!tx) throw new NotFoundError('Bank transaction was not found.');
  assertVersion(tx.version, payload.expectedVersion, 'bank transaction');
  domain.assertTransactionTransitionAllowed(tx, ['POSTED'], 'reverse');

  const account = await repo.findBankAccountById(client, orgId, tx.bank_account_id, true);
  let reversalJournalEntryId = null;
  if (tx.gl_journal_entry_id) {
    const rev = await accountingService.reverseJournalInTx(
      client,
      tenantContext,
      tx.gl_journal_entry_id,
      {
        reversalPostingDate: payload.reversalDate || domain.toDateOnlyString(tx.tx_date),
        reversalReason: `Reverse ${tx.tx_number}: ${payload.reversalReason}`,
        sourceModule: 'BANKING',
        sourceDocumentType: 'BANK_TX_REVERSAL',
        sourceDocumentId: tx.id
      },
      context
    );
    reversalJournalEntryId = rev.reversalEntry.id;
  }

  const nextBookBalance = domain.computeUpdatedAccountBookBalance({
    currentBookBalance: account.book_balance,
    direction: tx.direction,
    amount: tx.amount,
    reverse: true
  });
  await repo.updateBankAccountBalances(client, orgId, account.id, {
    bookBalance: nextBookBalance,
    actorUserId: tenantContext.userId
  });

  const reversed = await repo.markBankTransactionReversed(client, orgId, tx.id, {
    reversalJournalEntryId,
    reversalReason: payload.reversalReason,
    actorUserId: tenantContext.userId
  });

  await emitBankingAudit(client, tenantContext, {
    action: 'BANK_TX_REVERSED',
    entityType: 'bank_transaction',
    auditEntityType: 'TRANSACTION',
    entityId: reversed.id,
    documentNumber: reversed.tx_number,
    summary: `Reversed ${reversed.tx_number} -> Restored book balance ${nextBookBalance}.`,
    previousState: tx,
    newState: reversed,
    context
  });

  return { ...reversed, bankBookBalance: nextBookBalance };
}

async function reverseBankTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  txId,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_REVERSE
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    reverseBankTransactionInTx(client, tenantContext, txId, payload, context)
  );
}

async function listBankTransfers({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBankTransfers(client, tenantContext.organizationId, query)
  );
}

async function createBankTransfer({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_TX_CREATE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithBankingIdempotency(client, tenantContext, {
      operationScope: 'BANK_TRANSFER_CREATE',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: {
        fromBankAccountId: payload.fromBankAccountId,
        toBankAccountId: payload.toBankAccountId,
        transferDate: payload.transferDate,
        amount: payload.amount,
        feeAmount: payload.feeAmount || '0.0000'
      },
      responseStatus: 201,
      execute: async () => {
        if (payload.idempotencyKey) {
          const existing = await repo.findBankTransferByIdempotencyKey(
            client,
            orgId,
            payload.idempotencyKey
          );
          if (existing) return { ...existing, replayed: true };
        }

        if (payload.fromBankAccountId === payload.toBankAccountId) {
          throw new BusinessRuleError('Source and destination cash/bank accounts must differ.');
        }

        const fromAcct = await repo.findBankAccountById(client, orgId, payload.fromBankAccountId);
        const toAcct = await repo.findBankAccountById(client, orgId, payload.toBankAccountId);
        if (!fromAcct || !toAcct) {
          throw new NotFoundError('Source or destination cash/bank account was not found.');
        }
        if (fromAcct.currency_code !== toAcct.currency_code) {
          throw new BusinessRuleError(
            `Cross-currency internal transfer (${fromAcct.currency_code} -> ${toAcct.currency_code}) requires explicit FX conversion entry.`
          );
        }

        const transferNumber = await repo.allocateSequenceNumber(client, orgId, 'BANK_TRF', 'BTRF');
        const created = await repo.insertBankTransfer(client, {
          organizationId: orgId,
          companyId: payload.companyId || tenantContext.companyId || null,
          branchId: payload.branchId || tenantContext.branchId || null,
          transferNumber,
          fromBankAccountId: fromAcct.id,
          toBankAccountId: toAcct.id,
          transferDate: payload.transferDate,
          currencyCode: payload.currencyCode || fromAcct.currency_code,
          amount: payload.amount,
          feeAmount: payload.feeAmount || '0.0000',
          feeGlAccountId: payload.feeGlAccountId || null,
          referenceNumber: payload.referenceNumber || null,
          memo: payload.memo || null,
          status: payload.submitForApproval === false ? 'DRAFT' : 'PENDING_APPROVAL',
          idempotencyKey: payload.idempotencyKey || null,
          actorUserId: tenantContext.userId
        });

        await emitBankingAudit(client, tenantContext, {
          action: 'BANK_TRANSFER_CREATED',
          entityType: 'bank_transfer',
          auditEntityType: 'TRANSFER',
          entityId: created.id,
          documentNumber: created.transfer_number,
          summary: `Prepared transfer ${created.transfer_number} (${created.amount} ${created.currency_code}) from ${fromAcct.account_code} to ${toAcct.account_code}.`,
          newState: created,
          context
        });

        return created;
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function approveAndPostBankTransfer({
  pool,
  tenantContext,
  tenantCache = null,
  transferId,
  payload = {},
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_TRANSFER_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithBankingIdempotency(client, tenantContext, {
      operationScope: 'BANK_TRANSFER_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { transferId },
      execute: async () => {
        const transfer = await repo.findBankTransferById(client, orgId, transferId, true);
        if (!transfer) throw new NotFoundError('Internal bank transfer was not found.');
        assertVersion(transfer.version, payload.expectedVersion, 'bank transfer');
        domain.assertTransferTransitionAllowed(
          transfer,
          ['DRAFT', 'PENDING_APPROVAL'],
          'approve and post'
        );
        domain.assertTransferMakerCheckerSoD({
          actorUserId: tenantContext.userId,
          creatorUserId: transfer.created_by
        });

        // Deterministic account locking order to eliminate concurrent transfer deadlocks
        const [firstId, secondId] = [
          transfer.from_bank_account_id,
          transfer.to_bank_account_id
        ].sort();
        const firstAcct = await repo.findBankAccountById(client, orgId, firstId, true);
        const secondAcct = await repo.findBankAccountById(client, orgId, secondId, true);
        const fromAcct = firstAcct.id === transfer.from_bank_account_id ? firstAcct : secondAcct;
        const toAcct = firstAcct.id === transfer.to_bank_account_id ? firstAcct : secondAcct;

        const { lines, totalOutflow } = domain.buildBankTransferGlLines({
          fromBankAccount: fromAcct,
          toBankAccount: toAcct,
          amount: transfer.amount,
          feeAmount: transfer.fee_amount,
          feeGlAccountId: transfer.fee_gl_account_id,
          referenceNumber: transfer.reference_number
        });

        const postedJournal = await accountingService.postAutomatedEntryInTx(
          client,
          tenantContext,
          {
            companyId: transfer.company_id || null,
            branchId: transfer.branch_id || null,
            postingDate: domain.toDateOnlyString(transfer.transfer_date),
            sourceModule: 'BANKING',
            sourceDocumentType: 'BANK_TRANSFER',
            sourceDocumentId: transfer.id,
            currencyCode: transfer.currency_code,
            functionalCurrency: transfer.currency_code,
            exchangeRate: '1.00000000',
            memo: `Internal Transfer ${transfer.transfer_number}: ${fromAcct.account_code} -> ${toAcct.account_code}`,
            lines,
            idempotencyKey: `bank-trf-post-${transfer.id}`
          },
          context
        );

        const outNum = await repo.allocateSequenceNumber(client, orgId, 'BANK_TX', 'BTX');
        const outTx = await repo.insertBankTransaction(client, {
          organizationId: orgId,
          companyId: transfer.company_id,
          branchId: transfer.branch_id,
          bankAccountId: fromAcct.id,
          txNumber: outNum,
          txType: 'TRANSFER_OUT',
          direction: 'OUTFLOW',
          txDate: domain.toDateOnlyString(transfer.transfer_date),
          currencyCode: transfer.currency_code,
          functionalCurrency: transfer.currency_code,
          exchangeRate: '1.00000000',
          amount: totalOutflow,
          functionalAmount: totalOutflow,
          offsetGlAccountId: toAcct.gl_account_id,
          transferId: transfer.id,
          referenceNumber: transfer.reference_number || transfer.transfer_number,
          description: `Transfer Out to ${toAcct.account_name}`,
          status: 'PENDING_APPROVAL',
          actorUserId: tenantContext.userId
        });
        const postedOutTx = await repo.markBankTransactionPosted(client, orgId, outTx.id, {
          glJournalEntryId: postedJournal.id,
          actorUserId: tenantContext.userId
        });

        const inNum = await repo.allocateSequenceNumber(client, orgId, 'BANK_TX', 'BTX');
        const inTx = await repo.insertBankTransaction(client, {
          organizationId: orgId,
          companyId: transfer.company_id,
          branchId: transfer.branch_id,
          bankAccountId: toAcct.id,
          txNumber: inNum,
          txType: 'TRANSFER_IN',
          direction: 'INFLOW',
          txDate: domain.toDateOnlyString(transfer.transfer_date),
          currencyCode: transfer.currency_code,
          functionalCurrency: transfer.currency_code,
          exchangeRate: '1.00000000',
          amount: transfer.amount,
          functionalAmount: transfer.amount,
          offsetGlAccountId: fromAcct.gl_account_id,
          transferId: transfer.id,
          referenceNumber: transfer.reference_number || transfer.transfer_number,
          description: `Transfer In from ${fromAcct.account_name}`,
          status: 'PENDING_APPROVAL',
          actorUserId: tenantContext.userId
        });
        const postedInTx = await repo.markBankTransactionPosted(client, orgId, inTx.id, {
          glJournalEntryId: postedJournal.id,
          actorUserId: tenantContext.userId
        });

        const nextFromBalance = domain.computeUpdatedAccountBookBalance({
          currentBookBalance: fromAcct.book_balance,
          direction: 'OUTFLOW',
          amount: totalOutflow
        });
        const nextToBalance = domain.computeUpdatedAccountBookBalance({
          currentBookBalance: toAcct.book_balance,
          direction: 'INFLOW',
          amount: transfer.amount
        });

        await repo.updateBankAccountBalances(client, orgId, fromAcct.id, {
          bookBalance: nextFromBalance,
          actorUserId: tenantContext.userId
        });
        await repo.updateBankAccountBalances(client, orgId, toAcct.id, {
          bookBalance: nextToBalance,
          actorUserId: tenantContext.userId
        });

        const postedTransfer = await repo.markBankTransferPosted(client, orgId, transfer.id, {
          outflowTxId: postedOutTx.id,
          inflowTxId: postedInTx.id,
          glJournalEntryId: postedJournal.id,
          actorUserId: tenantContext.userId
        });

        await emitBankingAudit(client, tenantContext, {
          action: 'BANK_TRANSFER_POSTED',
          entityType: 'bank_transfer',
          auditEntityType: 'TRANSFER',
          entityId: postedTransfer.id,
          documentNumber: postedTransfer.transfer_number,
          summary: `Posted internal transfer ${postedTransfer.transfer_number}: ${fromAcct.account_code} (${nextFromBalance}) -> ${toAcct.account_code} (${nextToBalance}).`,
          previousState: transfer,
          newState: postedTransfer,
          outboxEventType: 'finance.banking.transfer_posted',
          outboxPayload: {
            transferId: postedTransfer.id,
            glJournalEntryId: postedJournal.id,
            outflowTxId: postedOutTx.id,
            inflowTxId: postedInTx.id
          },
          context
        });

        return {
          ...postedTransfer,
          outflowTx: postedOutTx,
          inflowTx: postedInTx,
          fromBookBalance: nextFromBalance,
          toBookBalance: nextToBalance
        };
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function reverseBankTransfer({
  pool,
  tenantContext,
  tenantCache = null,
  transferId,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_REVERSE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const transfer = await repo.findBankTransferById(client, orgId, transferId, true);
    if (!transfer) throw new NotFoundError('Internal bank transfer was not found.');
    assertVersion(transfer.version, payload.expectedVersion, 'bank transfer');
    domain.assertTransferTransitionAllowed(transfer, ['POSTED'], 'reverse');

    const outTx = transfer.outflow_tx_id
      ? await repo.findBankTransactionById(client, orgId, transfer.outflow_tx_id, true)
      : null;
    const inTx = transfer.inflow_tx_id
      ? await repo.findBankTransactionById(client, orgId, transfer.inflow_tx_id, true)
      : null;

    if (outTx) domain.assertTransactionTransitionAllowed(outTx, ['POSTED'], 'reverse');
    if (inTx) domain.assertTransactionTransitionAllowed(inTx, ['POSTED'], 'reverse');

    const [firstId, secondId] = [transfer.from_bank_account_id, transfer.to_bank_account_id].sort();
    const firstAcct = await repo.findBankAccountById(client, orgId, firstId, true);
    const secondAcct = await repo.findBankAccountById(client, orgId, secondId, true);
    const fromAcct = firstAcct.id === transfer.from_bank_account_id ? firstAcct : secondAcct;
    const toAcct = firstAcct.id === transfer.to_bank_account_id ? firstAcct : secondAcct;

    let reversalJournalEntryId = null;
    if (transfer.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        transfer.gl_journal_entry_id,
        {
          reversalPostingDate:
            payload.reversalDate || domain.toDateOnlyString(transfer.transfer_date),
          reversalReason: `Reverse Transfer ${transfer.transfer_number}: ${payload.reversalReason}`,
          sourceModule: 'BANKING',
          sourceDocumentType: 'BANK_TRANSFER_REVERSAL',
          sourceDocumentId: transfer.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const totalOutflow = outTx
      ? outTx.amount
      : formatMoney(toDecimal(transfer.amount).plus(toDecimal(transfer.fee_amount || '0')));

    const nextFromBalance = domain.computeUpdatedAccountBookBalance({
      currentBookBalance: fromAcct.book_balance,
      direction: 'OUTFLOW',
      amount: totalOutflow,
      reverse: true
    });
    const nextToBalance = domain.computeUpdatedAccountBookBalance({
      currentBookBalance: toAcct.book_balance,
      direction: 'INFLOW',
      amount: transfer.amount,
      reverse: true
    });

    await repo.updateBankAccountBalances(client, orgId, fromAcct.id, {
      bookBalance: nextFromBalance,
      actorUserId: tenantContext.userId
    });
    await repo.updateBankAccountBalances(client, orgId, toAcct.id, {
      bookBalance: nextToBalance,
      actorUserId: tenantContext.userId
    });

    if (outTx) {
      await repo.markBankTransactionReversed(client, orgId, outTx.id, {
        reversalJournalEntryId,
        reversalReason: payload.reversalReason,
        actorUserId: tenantContext.userId
      });
    }
    if (inTx) {
      await repo.markBankTransactionReversed(client, orgId, inTx.id, {
        reversalJournalEntryId,
        reversalReason: payload.reversalReason,
        actorUserId: tenantContext.userId
      });
    }

    const reversed = await repo.markBankTransferReversed(client, orgId, transfer.id, {
      reversalJournalEntryId,
      reversalReason: payload.reversalReason,
      actorUserId: tenantContext.userId
    });

    await emitBankingAudit(client, tenantContext, {
      action: 'BANK_TRANSFER_REVERSED',
      entityType: 'bank_transfer',
      auditEntityType: 'TRANSFER',
      entityId: reversed.id,
      documentNumber: reversed.transfer_number,
      summary: `Reversed internal transfer ${reversed.transfer_number}.`,
      previousState: transfer,
      newState: reversed,
      context
    });

    return { ...reversed, fromBookBalance: nextFromBalance, toBookBalance: nextToBalance };
  });
}

async function listProviderEvents({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listProviderEvents(client, tenantContext.organizationId, query)
  );
}

async function executeProviderSettlementLinkInTx(
  client,
  tenantContext,
  event,
  { offsetGlAccountId = null, simulateDownstreamFailure = false } = {},
  context = {}
) {
  const orgId = tenantContext.organizationId;
  await client.query('SAVEPOINT sp_provider_settlement');
  try {
    if (simulateDownstreamFailure) {
      throw new BusinessRuleError(
        'Simulated external settlement link outage — event safely preserved as FAILED_RECOVERABLE for retry.'
      );
    }

    const account = await repo.findBankAccountById(client, orgId, event.bank_account_id, true);
    if (!account) throw new NotFoundError('Bank account referenced by provider event not found.');

    let linkedReceiptId = event.target_ar_receipt_id || null;
    let resolvedOffsetId = offsetGlAccountId || null;

    if (event.target_subledger === 'AR_RECEIPT') {
      const arControl = await arService.getArControlForBankingInTx(client, orgId);
      if (!linkedReceiptId && event.target_customer_id) {
        const createdReceipt = await arService.createReceiptInTx(
          client,
          tenantContext,
          {
            customerId: event.target_customer_id,
            receiptDate: domain.toDateOnlyString(event.event_date),
            paymentMethod: event.provider_code === 'BANK_FEED' ? 'BANK_TRANSFER' : 'CARD',
            paymentReference: `${event.provider_code}:${event.external_event_id}`,
            currencyCode: event.currency_code,
            totalAmount: event.amount,
            depositAccountId: arControl?.cash_clearing_account_id || account.gl_account_id,
            autoPost: true,
            notes: `Auto-created from provider event ${event.provider_code}/${event.external_event_id}`,
            idempotencyKey: `prv-ar-${event.id}`
          },
          context
        );
        linkedReceiptId = createdReceipt.id;
      }
      if (!resolvedOffsetId) {
        resolvedOffsetId = arControl?.cash_clearing_account_id || null;
      }
    } else if (event.target_subledger === 'AP_PAYMENT' && !resolvedOffsetId) {
      const apControl = await apService.getApControlForBankingInTx(client, orgId);
      resolvedOffsetId = apControl?.cash_clearing_account_id || null;
    }

    const txNum = await repo.allocateSequenceNumber(client, orgId, 'BANK_TX', 'BTX');
    const isInflow = event.settlement_direction === 'INFLOW';
    const draftTx = await repo.insertBankTransaction(client, {
      organizationId: orgId,
      companyId: account.company_id || tenantContext.companyId || null,
      branchId: account.branch_id || tenantContext.branchId || null,
      bankAccountId: account.id,
      txNumber: txNum,
      txType: isInflow ? 'RECEIPT' : 'DISBURSEMENT',
      direction: event.settlement_direction,
      txDate: domain.toDateOnlyString(event.event_date),
      currencyCode: event.currency_code,
      functionalCurrency: event.currency_code,
      exchangeRate: '1.00000000',
      amount: event.amount,
      functionalAmount: event.amount,
      offsetGlAccountId: resolvedOffsetId,
      arReceiptId: linkedReceiptId,
      apPaymentId: event.target_ap_payment_id || null,
      providerEventId: event.id,
      referenceNumber: `${event.provider_code}:${event.external_event_id}`,
      description: `Provider Settlement (${event.provider_code} ${event.event_type})`,
      status: 'PENDING_APPROVAL',
      idempotencyKey: `prv-tx-${event.id}`,
      actorUserId: tenantContext.userId
    });

    const postedTx = await postBankTransactionInTx(client, tenantContext, draftTx, context);
    await client.query('RELEASE SAVEPOINT sp_provider_settlement');

    const updatedEvent = await repo.updateProviderEventStatus(client, orgId, event.id, {
      processingStatus: 'PROCESSED',
      bankTxId: postedTx.id,
      targetArReceiptId: linkedReceiptId,
      errorMessage: null
    });

    await emitBankingAudit(client, tenantContext, {
      action: 'PROVIDER_EVENT_PROCESSED',
      entityType: 'payment_provider_event',
      auditEntityType: 'PROVIDER_EVENT',
      entityId: updatedEvent.id,
      documentNumber: updatedEvent.external_event_id,
      summary: `Processed external ${updatedEvent.provider_code} event ${updatedEvent.external_event_id} -> Bank tx ${postedTx.tx_number}.`,
      newState: updatedEvent,
      context
    });

    return { ...updatedEvent, bankTransaction: postedTx, replayed: false };
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT sp_provider_settlement');
    const failed = await repo.updateProviderEventStatus(client, orgId, event.id, {
      processingStatus: 'FAILED_RECOVERABLE',
      errorMessage: err.message,
      incrementRetry: true
    });
    await emitBankingAudit(client, tenantContext, {
      action: 'PROVIDER_EVENT_FAILED_RECOVERABLE',
      entityType: 'payment_provider_event',
      auditEntityType: 'PROVIDER_EVENT',
      entityId: failed.id,
      documentNumber: failed.external_event_id,
      summary: `External ${failed.provider_code} event ${failed.external_event_id} staged as FAILED_RECOVERABLE: ${err.message}`,
      newState: failed,
      context
    });
    return { ...failed, replayed: false, recovered: false };
  }
}

async function ingestProviderEvent({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_PROVIDER_INGEST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (!payload.signatureVerified) {
      throw new ForbiddenError(
        'External payment provider event signature verification failed.',
        ERROR_CODES.FORBIDDEN
      );
    }

    const reqHash = domain.hashProviderPayload({
      providerCode: payload.providerCode,
      externalEventId: payload.externalEventId,
      amount: payload.amount,
      eventType: payload.eventType,
      bankAccountId: payload.bankAccountId
    });

    const existing = await repo.findProviderEventByExternalId(
      client,
      orgId,
      payload.providerCode,
      payload.externalEventId
    );
    if (existing) {
      if (existing.raw_payload_hash !== reqHash) {
        throw new ConflictError(
          `External event "${payload.providerCode}/${payload.externalEventId}" already exists with a different payload.`,
          ERROR_CODES.CONFLICT
        );
      }
      if (existing.processing_status === 'PROCESSED') {
        const linkedTx = existing.bank_tx_id
          ? await repo.findBankTransactionById(client, orgId, existing.bank_tx_id)
          : null;
        return {
          ...existing,
          bankTransaction: linkedTx,
          replayed: true,
          duplicateIgnored: true
        };
      }
    }

    const bankAccount =
      !existing && !payload.currencyCode && payload.bankAccountId
        ? await repo.findBankAccountById(client, orgId, payload.bankAccountId)
        : null;

    const eventRow =
      existing ||
      (await repo.insertProviderEvent(client, {
        organizationId: orgId,
        providerCode: payload.providerCode,
        externalEventId: payload.externalEventId,
        eventType: payload.eventType,
        bankAccountId: payload.bankAccountId,
        settlementDirection: payload.settlementDirection || 'INFLOW',
        targetSubledger: payload.targetSubledger || 'NONE',
        targetCustomerId: payload.targetCustomerId || null,
        targetSupplierId: payload.targetSupplierId || null,
        targetArReceiptId: payload.targetArReceiptId || null,
        targetApPaymentId: payload.targetApPaymentId || null,
        currencyCode: payload.currencyCode || bankAccount?.currency_code || 'PKR',
        amount: payload.amount,
        eventDate: payload.eventDate,
        signatureVerified: true,
        rawPayloadHash: reqHash,
        processingStatus: 'RECEIVED',
        idempotencyKey: payload.idempotencyKey || null,
        actorUserId: tenantContext.userId
      }));

    return executeProviderSettlementLinkInTx(
      client,
      tenantContext,
      eventRow,
      {
        offsetGlAccountId: payload.offsetGlAccountId || null,
        simulateDownstreamFailure: Boolean(payload.simulateDownstreamFailure)
      },
      context
    );
  });
}

async function recoverProviderEvent({
  pool,
  tenantContext,
  tenantCache = null,
  eventId,
  payload = {},
  context = {}
}) {
  await authorizeBanking({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_BANKING_PROVIDER_INGEST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findProviderEventById(client, orgId, eventId, true);
    if (!existing) throw new NotFoundError('External payment provider event was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'provider event');

    if (existing.processing_status === 'PROCESSED') {
      const linkedTx = existing.bank_tx_id
        ? await repo.findBankTransactionById(client, orgId, existing.bank_tx_id)
        : null;
      return { ...existing, bankTransaction: linkedTx, replayed: true };
    }

    const res = await executeProviderSettlementLinkInTx(
      client,
      tenantContext,
      existing,
      {
        offsetGlAccountId: payload.offsetGlAccountId || null,
        simulateDownstreamFailure: false
      },
      context
    );
    return { ...res, recovered: res.processing_status === 'PROCESSED' };
  });
}

module.exports = {
  listBankTransactions,
  getBankTransactionById,
  createBankTransaction,
  approveAndPostBankTransaction,
  reverseBankTransaction,
  reverseBankTransactionInTx,
  createAndPostLinkedBankMovementInTx,
  postBankTransactionInTx,
  listBankTransfers,
  createBankTransfer,
  approveAndPostBankTransfer,
  reverseBankTransfer,
  listProviderEvents,
  ingestProviderEvent,
  recoverProviderEvent
};
