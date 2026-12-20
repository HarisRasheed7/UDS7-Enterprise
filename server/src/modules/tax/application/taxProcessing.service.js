'use strict';

const { PERMISSIONS, ERROR_CODES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { accountingService } = require('../../../accounting');
const { ConflictError, NotFoundError, ValidationError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeTax,
  emitTaxAudit,
  runWithTaxIdempotency
} = require('./taxSupport');

async function validateExemptionRefsInTx(client, orgId, payload) {
  if (payload.partyType === 'CUSTOMER') {
    if (!payload.customerId) {
      throw new ValidationError('customerId is required for CUSTOMER tax exemptions.');
    }
    const cust = await repo.findCustomerById(client, orgId, payload.customerId);
    if (!cust) throw new NotFoundError(`Customer ${payload.customerId} not found.`);
  }
  if (payload.partyType === 'SUPPLIER') {
    if (!payload.supplierId) {
      throw new ValidationError('supplierId is required for SUPPLIER tax exemptions.');
    }
    const sup = await repo.findSupplierById(client, orgId, payload.supplierId);
    if (!sup) throw new NotFoundError(`Supplier ${payload.supplierId} not found.`);
  }
  if (payload.partyType === 'PRODUCT') {
    if (!payload.productId) {
      throw new ValidationError('productId is required for PRODUCT tax exemptions.');
    }
    const prod = await repo.findProductById(client, orgId, payload.productId);
    if (!prod) throw new NotFoundError(`Product ${payload.productId} not found.`);
  }
  if (payload.taxCodeId) {
    const tc = await repo.findTaxCodeById(client, orgId, payload.taxCodeId);
    if (!tc) throw new NotFoundError(`Tax code ${payload.taxCodeId} not found.`);
  }
  if (payload.documentId) {
    const doc = await repo.findDocumentById(client, orgId, payload.documentId);
    if (!doc) throw new NotFoundError(`Evidence document ${payload.documentId} not found.`);
  }
}

async function listExemptions({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listExemptions(client, tenantContext.organizationId, filters)
  );
}

async function createExemption({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_EXEMPTION_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    await validateExemptionRefsInTx(client, orgId, payload);

    try {
      const created = await repo.insertExemption(client, {
        organizationId: orgId,
        actorUserId: tenantContext.userId || null,
        status: payload.submitImmediately ? 'SUBMITTED' : 'DRAFT',
        ...payload
      });
      await emitTaxAudit(client, tenantContext, {
        action: 'TAX_EXEMPTION_CREATED',
        entityType: 'tax_exemption',
        auditEntityType: 'EXEMPTION',
        entityId: created.id,
        documentNumber: created.certificateNumber,
        summary: `Created tax exemption ${created.certificateNumber} (${created.exemptionRatePct}% for ${created.partyType})`,
        newState: created,
        outboxEventType: 'finance.tax.exemption.created',
        outboxPayload: { exemptionId: created.id, status: created.status },
        context
      });
      return created;
    } catch (err) {
      if (err && err.code === '23505') {
        throw new ConflictError(
          `Exemption certificate ${payload.certificateNumber} already exists.`,
          ERROR_CODES.CONFLICT
        );
      }
      throw err;
    }
  });
}

async function decideExemption({
  pool,
  tenantContext,
  tenantCache = null,
  exemptionId,
  payload,
  context = {}
}) {
  const permissionCode =
    payload.decision === 'APPROVE'
      ? PERMISSIONS.FINANCE_TAX_EXEMPTION_APPROVE
      : PERMISSIONS.FINANCE_TAX_EXEMPTION_MANAGE;

  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findExemptionById(client, orgId, exemptionId);
    if (!existing) throw new NotFoundError('Tax exemption not found.');
    assertVersion(existing.version, payload.expectedVersion, 'tax exemption');

    let updated;
    let action;
    if (payload.decision === 'APPROVE') {
      domain.assertExemptionApprovalTransition(existing, tenantContext.userId);
      updated = await repo.approveExemption(
        client,
        orgId,
        exemptionId,
        tenantContext.userId || null
      );
      action = 'TAX_EXEMPTION_APPROVED';
    } else {
      domain.assertExemptionRevokeTransition(existing);
      updated = await repo.revokeExemption(
        client,
        orgId,
        exemptionId,
        tenantContext.userId || null
      );
      action = 'TAX_EXEMPTION_REVOKED';
    }

    await emitTaxAudit(client, tenantContext, {
      action,
      entityType: 'tax_exemption',
      auditEntityType: 'EXEMPTION',
      entityId: updated.id,
      documentNumber: updated.certificateNumber,
      summary: `${action} certificate ${updated.certificateNumber}${payload.reason ? `: ${payload.reason}` : ''}`,
      previousState: existing,
      newState: updated,
      outboxEventType:
        payload.decision === 'APPROVE'
          ? 'finance.tax.exemption.approved'
          : 'finance.tax.exemption.revoked',
      outboxPayload: { exemptionId: updated.id, status: updated.status },
      context
    });
    return updated;
  });
}

async function resolveCalculationInputsInTx(client, orgId, payload) {
  const inputLines =
    Array.isArray(payload.lines) && payload.lines.length > 0
      ? payload.lines
      : [
          {
            taxCodeId: payload.taxCodeId || undefined,
            taxGroupId: payload.taxGroupId || undefined,
            baseAmount: payload.baseAmount,
            exemptionId: payload.exemptionId || null
          }
        ];

  let headerExemption = null;
  if (payload.exemptionId) {
    headerExemption = await repo.findExemptionById(client, orgId, payload.exemptionId);
    if (!headerExemption)
      throw new NotFoundError(`Tax exemption ${payload.exemptionId} not found.`);
  }

  const resolvedLines = [];
  for (const line of inputLines) {
    if (!line.taxCodeId && !line.taxGroupId) {
      throw new ValidationError('Each calculation line requires taxCodeId or taxGroupId.');
    }

    let lineExemption = headerExemption;
    if (line.exemptionId) {
      lineExemption = await repo.findExemptionById(client, orgId, line.exemptionId);
      if (!lineExemption) throw new NotFoundError(`Tax exemption ${line.exemptionId} not found.`);
    }

    if (line.taxGroupId) {
      const group = await repo.findTaxGroupById(client, orgId, line.taxGroupId);
      if (!group) throw new NotFoundError(`Tax group ${line.taxGroupId} not found.`);

      const groupItems = [];
      for (const gi of group.items || []) {
        const tc = await repo.findTaxCodeById(client, orgId, gi.taxCodeId);
        let itemExemption = lineExemption;
        if (!itemExemption && (payload.partyId || line.productId)) {
          itemExemption = await repo.findApplicableApprovedExemption(client, orgId, {
            partyType: payload.partyType || null,
            partyId: payload.partyId || null,
            productId: line.productId || null,
            taxCodeId: gi.taxCodeId,
            transactionDate: payload.transactionDate
          });
        }
        groupItems.push({
          ...gi,
          taxCode: tc,
          exemption: itemExemption
        });
      }

      resolvedLines.push({
        baseAmount: line.baseAmount,
        isInclusiveOverride: line.isInclusiveOverride ?? null,
        group,
        groupItems,
        exemption: lineExemption
      });
    } else {
      const tc = await repo.findTaxCodeById(client, orgId, line.taxCodeId);
      if (!tc) throw new NotFoundError(`Tax code ${line.taxCodeId} not found.`);

      if (!lineExemption && (payload.partyId || line.productId)) {
        lineExemption = await repo.findApplicableApprovedExemption(client, orgId, {
          partyType: payload.partyType || null,
          partyId: payload.partyId || null,
          productId: line.productId || null,
          taxCodeId: tc.id,
          transactionDate: payload.transactionDate
        });
      }

      resolvedLines.push({
        baseAmount: line.baseAmount,
        isInclusiveOverride: line.isInclusiveOverride ?? null,
        taxCode: tc,
        exemption: lineExemption
      });
    }
  }

  return resolvedLines;
}

async function calculateTax({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  const permissionCode = payload.persistTransaction
    ? PERMISSIONS.FINANCE_TAX_CALCULATE
    : PERMISSIONS.FINANCE_TAX_VIEW;

  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executeCalc = async () => {
      if (payload.jurisdictionId) {
        const j = await repo.findJurisdictionById(client, orgId, payload.jurisdictionId);
        if (!j) throw new NotFoundError(`Tax jurisdiction ${payload.jurisdictionId} not found.`);
      }

      const resolvedLines = await resolveCalculationInputsInTx(client, orgId, payload);
      const breakdown = domain.calculateTaxDocument({
        transactionDate: payload.transactionDate,
        direction: payload.direction,
        resolvedLines
      });

      if (!payload.persistTransaction) {
        return {
          persisted: false,
          transactionDate: payload.transactionDate,
          direction: payload.direction,
          currencyCode: payload.currencyCode,
          functionalCurrency: payload.functionalCurrency,
          exchangeRate: payload.exchangeRate,
          ...breakdown
        };
      }

      const taxTxNumber = await repo.allocateTaxSequence(client, orgId, 'TAX_TRANSACTION', 'TAX');
      const created = await repo.insertTaxTransaction(client, {
        organizationId: orgId,
        companyId: payload.companyId || null,
        branchId: payload.branchId || null,
        taxTxNumber,
        sourceModule: payload.sourceModule,
        sourceDocumentType: payload.sourceDocumentType,
        sourceDocumentId: payload.sourceDocumentId || null,
        sourceDocumentNumber: payload.sourceDocumentNumber || null,
        transactionDate: payload.transactionDate,
        direction: payload.direction,
        partyType: payload.partyType || null,
        partyId: payload.partyId || null,
        jurisdictionId: payload.jurisdictionId || null,
        taxGroupId: payload.taxGroupId || null,
        currencyCode: payload.currencyCode,
        functionalCurrency: payload.functionalCurrency,
        exchangeRate: payload.exchangeRate,
        ...breakdown,
        notes: payload.notes || null,
        idempotencyKey: payload.idempotencyKey || null,
        actorUserId: tenantContext.userId || null
      });

      await emitTaxAudit(client, tenantContext, {
        action: 'TAX_TRANSACTION_CALCULATED',
        entityType: 'tax_transaction',
        auditEntityType: 'TAX_TRANSACTION',
        entityId: created.id,
        documentNumber: created.taxTxNumber,
        summary: `Calculated tax transaction ${created.taxTxNumber} (${created.currencyCode} tax=${created.taxAmount})`,
        newState: created,
        outboxEventType: 'finance.tax.transaction.calculated',
        outboxPayload: {
          taxTransactionId: created.id,
          taxTxNumber: created.taxTxNumber,
          taxAmount: created.taxAmount
        },
        context
      });

      return { persisted: true, transaction: created };
    };

    if (payload.persistTransaction && payload.idempotencyKey) {
      const idem = await runWithTaxIdempotency(client, tenantContext, {
        operationScope: 'TAX_CALCULATE',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: payload,
        responseStatus: 201,
        execute: executeCalc
      });
      return idem.data;
    }

    return executeCalc();
  });
}

async function listTaxTransactions({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listTaxTransactions(client, tenantContext.organizationId, filters)
  );
}

async function getTaxTransactionById({
  pool,
  tenantContext,
  tenantCache = null,
  taxTransactionId
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const tx = await repo.findTaxTransactionById(
      client,
      tenantContext.organizationId,
      taxTransactionId
    );
    if (!tx) throw new NotFoundError('Tax transaction not found.');
    return tx;
  });
}

async function postTaxTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  taxTransactionId,
  payload,
  context = {}
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_POST
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executePost = async () => {
      const existing = await repo.findTaxTransactionById(client, orgId, taxTransactionId);
      if (!existing) throw new NotFoundError('Tax transaction not found.');
      assertVersion(existing.version, payload.expectedVersion, 'tax transaction');
      domain.assertTaxTransactionPostTransition(existing, tenantContext.userId);

      const offsetAcc = await repo.findGlAccountById(client, orgId, payload.offsetAccountId);
      if (!offsetAcc || offsetAcc.status !== 'ACTIVE') {
        throw new NotFoundError(`Active offset GL account ${payload.offsetAccountId} not found.`);
      }

      const glLines = domain.buildTaxPostingGlLines({
        tx: existing,
        txLines: existing.lines,
        offsetAccountId: payload.offsetAccountId,
        memo: payload.memo
      });

      let glJournalEntryId = null;
      if (glLines.length > 0) {
        const postedJournal = await accountingService.postAutomatedEntryInTx(
          client,
          tenantContext,
          {
            companyId: existing.companyId || null,
            branchId: existing.branchId || null,
            postingDate: payload.postingDate || existing.transactionDate,
            sourceModule: 'TAX',
            sourceDocumentType: 'TAX_TRANSACTION',
            sourceDocumentId: existing.id,
            currencyCode: existing.currencyCode,
            functionalCurrency: existing.functionalCurrency,
            exchangeRate: existing.exchangeRate,
            memo: payload.memo || `Tax Posting ${existing.taxTxNumber}`,
            lines: glLines,
            idempotencyKey: `tax-post-${existing.id}`
          },
          context
        );
        glJournalEntryId = postedJournal.id;
      }

      const posted = await repo.markTaxTransactionPosted(client, orgId, existing.id, {
        actorUserId: tenantContext.userId || null,
        glJournalEntryId
      });

      await emitTaxAudit(client, tenantContext, {
        action: 'TAX_TRANSACTION_POSTED',
        entityType: 'tax_transaction',
        auditEntityType: 'TAX_TRANSACTION',
        entityId: posted.id,
        documentNumber: posted.taxTxNumber,
        summary: `Posted tax transaction ${posted.taxTxNumber} to GL`,
        previousState: existing,
        newState: posted,
        outboxEventType: 'finance.tax.transaction.posted',
        outboxPayload: {
          taxTransactionId: posted.id,
          taxTxNumber: posted.taxTxNumber,
          glJournalEntryId
        },
        context
      });

      return posted;
    };

    if (payload.idempotencyKey) {
      const idem = await runWithTaxIdempotency(client, tenantContext, {
        operationScope: 'TAX_POST',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: { taxTransactionId, ...payload },
        responseStatus: 200,
        execute: executePost
      });
      return idem.data;
    }

    return executePost();
  });
}

async function reverseTaxTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  taxTransactionId,
  payload,
  context = {}
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_REVERSE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findTaxTransactionById(client, orgId, taxTransactionId);
    if (!existing) throw new NotFoundError('Tax transaction not found.');
    assertVersion(existing.version, payload.expectedVersion, 'tax transaction');
    domain.assertTaxTransactionReverseTransition(existing);

    let reversalJournalEntryId = null;
    if (existing.glJournalEntryId) {
      const revResult = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        existing.glJournalEntryId,
        {
          reversalPostingDate: payload.reversalDate || existing.transactionDate,
          reversalReason: `Tax Reversal (${existing.taxTxNumber}): ${payload.reason}`,
          sourceModule: 'TAX',
          sourceDocumentType: 'TAX_REVERSAL',
          sourceDocumentId: existing.id
        },
        context
      );
      reversalJournalEntryId = revResult.reversalEntry ? revResult.reversalEntry.id : null;
    }

    const reversed = await repo.markTaxTransactionReversed(client, orgId, existing.id, {
      actorUserId: tenantContext.userId || null,
      reversalJournalEntryId,
      reason: payload.reason
    });

    await emitTaxAudit(client, tenantContext, {
      action: 'TAX_TRANSACTION_REVERSED',
      entityType: 'tax_transaction',
      auditEntityType: 'TAX_TRANSACTION',
      entityId: reversed.id,
      documentNumber: reversed.taxTxNumber,
      summary: `Reversed posted tax transaction ${reversed.taxTxNumber}: ${payload.reason}`,
      previousState: existing,
      newState: reversed,
      outboxEventType: 'finance.tax.transaction.reversed',
      outboxPayload: {
        taxTransactionId: reversed.id,
        taxTxNumber: reversed.taxTxNumber,
        reversalJournalEntryId
      },
      context
    });

    return reversed;
  });
}

async function getTaxSummaryReport({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const statusFilter = query.status || (query.includeUnposted ? null : 'POSTED');
    const transactions = await repo.listTaxTransactions(client, orgId, {
      fromDate: query.fromDate || null,
      toDate: query.toDate || null,
      jurisdictionId: query.jurisdictionId || null,
      companyId: query.companyId || null,
      direction: query.direction || null,
      status: statusFilter,
      includeLines: true,
      limit: 500
    });

    const summary = domain.buildTaxPeriodSummary(transactions);

    // Group breakdown by taxCodeSnapshot for statutory return boxes.
    const byTaxCodeMap = new Map();
    for (const tx of transactions) {
      if (tx.status === 'REVERSED') continue;
      for (const ln of tx.lines || []) {
        const key = `${tx.direction}:${ln.taxCodeSnapshot}`;
        const prev = byTaxCodeMap.get(key) || {
          direction: tx.direction,
          taxCode: ln.taxCodeSnapshot,
          taxCategory: ln.taxCategorySnapshot,
          taxableAmount: 0,
          exemptAmount: 0,
          taxAmount: 0,
          withholdingAmount: 0,
          lineCount: 0
        };
        prev.taxableAmount += Number(ln.taxableAmount || 0);
        prev.exemptAmount += Number(ln.exemptAmount || 0);
        prev.taxAmount += Number(ln.taxAmount || 0);
        prev.withholdingAmount += Number(ln.withholdingAmount || 0);
        prev.lineCount += 1;
        byTaxCodeMap.set(key, prev);
      }
    }

    const byTaxCode = Array.from(byTaxCodeMap.values()).map((row) => ({
      ...row,
      taxableAmount: domain.toMoney4(row.taxableAmount),
      exemptAmount: domain.toMoney4(row.exemptAmount),
      taxAmount: domain.toMoney4(row.taxAmount),
      withholdingAmount: domain.toMoney4(row.withholdingAmount)
    }));

    return {
      filters: {
        fromDate: query.fromDate || null,
        toDate: query.toDate || null,
        jurisdictionId: query.jurisdictionId || null,
        direction: query.direction || null,
        status: statusFilter
      },
      summary,
      byTaxCode,
      transactions
    };
  });
}

function escapeCsvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

async function exportTaxReportCsv({
  pool,
  tenantContext,
  tenantCache = null,
  query = {},
  context = {}
}) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_EXPORT
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const statusFilter = query.status || (query.includeUnposted ? null : 'POSTED');
    const transactions = await repo.listTaxTransactions(client, orgId, {
      fromDate: query.fromDate || null,
      toDate: query.toDate || null,
      jurisdictionId: query.jurisdictionId || null,
      companyId: query.companyId || null,
      direction: query.direction || null,
      status: statusFilter,
      includeLines: true,
      limit: 500
    });

    const header = [
      'TaxTxNumber',
      'TransactionDate',
      'Direction',
      'Status',
      'Currency',
      'BaseAmount',
      'TaxableAmount',
      'ExemptAmount',
      'TaxAmount',
      'WithholdingAmount',
      'GrossAmount',
      'SourceDocumentNumber',
      'GLJournalEntryId'
    ].join(',');

    const rows = transactions.map((tx) =>
      [
        tx.taxTxNumber,
        tx.transactionDate,
        tx.direction,
        tx.status,
        tx.currencyCode,
        tx.baseAmount,
        tx.taxableAmount,
        tx.exemptAmount,
        tx.taxAmount,
        tx.withholdingAmount,
        tx.grossAmount,
        tx.sourceDocumentNumber || '',
        tx.glJournalEntryId || ''
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    const csv = [header, ...rows].join('\n');

    await emitTaxAudit(client, tenantContext, {
      action: 'TAX_REPORT_EXPORTED',
      entityType: 'tax_report',
      auditEntityType: 'TAX_REPORT',
      entityId: orgId,
      summary: `Exported statutory tax liability CSV (${transactions.length} transactions)`,
      outboxEventType: 'finance.tax.report.exported',
      outboxPayload: {
        count: transactions.length,
        fromDate: query.fromDate || null,
        toDate: query.toDate || null
      },
      context
    });

    return {
      filename: `tax-liability-report-${query.fromDate || 'all'}-to-${query.toDate || 'all'}.csv`,
      mimeType: 'text/csv',
      rowCount: transactions.length,
      csv
    };
  });
}

async function listTaxAuditEvents({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeTax({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_TAX_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listTaxAuditEvents(client, tenantContext.organizationId, query)
  );
}

module.exports = {
  listExemptions,
  createExemption,
  decideExemption,
  calculateTax,
  listTaxTransactions,
  getTaxTransactionById,
  postTaxTransaction,
  reverseTaxTransaction,
  getTaxSummaryReport,
  exportTaxReportCsv,
  listTaxAuditEvents
};
