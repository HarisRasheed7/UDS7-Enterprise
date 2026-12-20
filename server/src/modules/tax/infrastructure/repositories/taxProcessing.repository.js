'use strict';

const { toDateOnly } = require('./taxCommon.repository');

function mapExemption(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    certificateNumber: r.certificate_number,
    partyType: r.party_type,
    customerId: r.customer_id,
    supplierId: r.supplier_id,
    productId: r.product_id,
    taxCodeId: r.tax_code_id,
    exemptionRatePct: String(r.exemption_rate_pct),
    effectiveFrom: toDateOnly(r.effective_from),
    effectiveTo: toDateOnly(r.effective_to),
    documentId: r.document_id,
    reason: r.reason,
    status: r.status,
    createdBy: r.created_by,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    revokedBy: r.revoked_by,
    revokedAt: r.revoked_at,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapTaxTxLine(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    taxTransactionId: r.tax_transaction_id,
    lineNumber: Number(r.line_number),
    taxCodeId: r.tax_code_id,
    taxRateVersionId: r.tax_rate_version_id,
    exemptionId: r.exemption_id,
    taxCodeSnapshot: r.tax_code_snapshot,
    taxCategorySnapshot: r.tax_category_snapshot,
    ratePercentSnapshot: String(r.rate_percent_snapshot),
    isInclusiveSnapshot: Boolean(r.is_inclusive_snapshot),
    roundingModeSnapshot: r.rounding_mode_snapshot,
    roundingPrecisionSnapshot: Number(r.rounding_precision_snapshot),
    glAccountId: r.gl_account_id,
    baseAmount: String(r.base_amount),
    taxableAmount: String(r.taxable_amount),
    exemptAmount: String(r.exempt_amount),
    taxAmount: String(r.tax_amount),
    withholdingAmount: String(r.withholding_amount),
    createdAt: r.created_at
  };
}

function mapTaxTransaction(r, lines = undefined) {
  if (!r) return null;
  const out = {
    id: r.id,
    organizationId: r.organization_id,
    companyId: r.company_id,
    branchId: r.branch_id,
    taxTxNumber: r.tax_tx_number,
    sourceModule: r.source_module,
    sourceDocumentType: r.source_document_type,
    sourceDocumentId: r.source_document_id,
    sourceDocumentNumber: r.source_document_number,
    transactionDate: toDateOnly(r.transaction_date),
    direction: r.direction,
    partyType: r.party_type,
    partyId: r.party_id,
    jurisdictionId: r.jurisdiction_id,
    taxGroupId: r.tax_group_id,
    currencyCode: r.currency_code,
    functionalCurrency: r.functional_currency,
    exchangeRate: String(r.exchange_rate),
    baseAmount: String(r.base_amount),
    taxableAmount: String(r.taxable_amount),
    exemptAmount: String(r.exempt_amount),
    taxAmount: String(r.tax_amount),
    withholdingAmount: String(r.withholding_amount),
    grossAmount: String(r.gross_amount),
    status: r.status,
    glJournalEntryId: r.gl_journal_entry_id,
    reversalJournalEntryId: r.reversal_journal_entry_id,
    notes: r.notes,
    idempotencyKey: r.idempotency_key,
    createdBy: r.created_by,
    postedBy: r.posted_by,
    postedAt: r.posted_at,
    reversedBy: r.reversed_by,
    reversedAt: r.reversed_at,
    reversalReason: r.reversal_reason,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
  if (lines !== undefined) {
    out.lines = lines;
  }
  return out;
}

async function listExemptions(client, organizationId, { status = null, partyType = null } = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (status) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  if (partyType) {
    params.push(partyType);
    where.push(`party_type = $${params.length}`);
  }
  const { rows } = await client.query(
    `SELECT * FROM tax_exemptions WHERE ${where.join(' AND ')} ORDER BY created_at DESC`,
    params
  );
  return rows.map(mapExemption);
}

async function findExemptionById(client, organizationId, id) {
  if (!id) return null;
  const { rows } = await client.query(
    `SELECT * FROM tax_exemptions WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  return mapExemption(rows[0]);
}

async function findApplicableApprovedExemption(
  client,
  organizationId,
  { partyType = null, partyId = null, productId = null, taxCodeId = null, transactionDate }
) {
  const params = [organizationId, transactionDate];
  const matchClauses = [];
  if (partyType === 'CUSTOMER' && partyId) {
    params.push(partyId);
    matchClauses.push(`(party_type = 'CUSTOMER' AND customer_id = $${params.length})`);
  }
  if (partyType === 'SUPPLIER' && partyId) {
    params.push(partyId);
    matchClauses.push(`(party_type = 'SUPPLIER' AND supplier_id = $${params.length})`);
  }
  if (productId) {
    params.push(productId);
    matchClauses.push(`(party_type = 'PRODUCT' AND product_id = $${params.length})`);
  }
  if (matchClauses.length === 0) return null;

  let taxCodeClause = '';
  if (taxCodeId) {
    params.push(taxCodeId);
    taxCodeClause = ` AND (tax_code_id IS NULL OR tax_code_id = $${params.length})`;
  }

  const { rows } = await client.query(
    `SELECT * FROM tax_exemptions
     WHERE organization_id = $1
       AND status = 'APPROVED'
       AND effective_from <= $2::date
       AND (effective_to IS NULL OR effective_to >= $2::date)
       AND (${matchClauses.join(' OR ')})
       ${taxCodeClause}
     ORDER BY exemption_rate_pct DESC, approved_at DESC NULLS LAST
     LIMIT 1`,
    params
  );
  return mapExemption(rows[0]);
}

async function insertExemption(client, data) {
  const { rows } = await client.query(
    `INSERT INTO tax_exemptions (
       organization_id, certificate_number, party_type, customer_id, supplier_id,
       product_id, tax_code_id, exemption_rate_pct, effective_from, effective_to,
       document_id, reason, status, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING *`,
    [
      data.organizationId,
      data.certificateNumber,
      data.partyType,
      data.customerId || null,
      data.supplierId || null,
      data.productId || null,
      data.taxCodeId || null,
      data.exemptionRatePct ?? '100.00',
      data.effectiveFrom,
      data.effectiveTo || null,
      data.documentId || null,
      data.reason,
      data.status || 'DRAFT',
      data.actorUserId || null
    ]
  );
  return mapExemption(rows[0]);
}

async function approveExemption(client, organizationId, id, actorUserId) {
  const { rows } = await client.query(
    `UPDATE tax_exemptions
     SET status = 'APPROVED',
         approved_by = $3,
         approved_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, id, actorUserId]
  );
  return mapExemption(rows[0]);
}

async function revokeExemption(client, organizationId, id, actorUserId) {
  const { rows } = await client.query(
    `UPDATE tax_exemptions
     SET status = 'REVOKED',
         revoked_by = $3,
         revoked_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, id, actorUserId]
  );
  return mapExemption(rows[0]);
}

async function listTaxTransactionLines(client, organizationId, taxTransactionId) {
  const { rows } = await client.query(
    `SELECT * FROM tax_transaction_lines
     WHERE organization_id = $1 AND tax_transaction_id = $2
     ORDER BY line_number ASC`,
    [organizationId, taxTransactionId]
  );
  return rows.map(mapTaxTxLine);
}

async function insertTaxTransaction(client, data) {
  const { rows } = await client.query(
    `INSERT INTO tax_transactions (
       organization_id, company_id, branch_id, tax_tx_number, source_module,
       source_document_type, source_document_id, source_document_number,
       transaction_date, direction, party_type, party_id, jurisdiction_id,
       tax_group_id, currency_code, functional_currency, exchange_rate,
       base_amount, taxable_amount, exempt_amount, tax_amount,
       withholding_amount, gross_amount, status, notes, idempotency_key, created_by
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8,
       $9, $10, $11, $12, $13,
       $14, $15, $16, $17,
       $18, $19, $20, $21,
       $22, $23, 'CALCULATED', $24, $25, $26
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.taxTxNumber,
      data.sourceModule || 'TAX',
      data.sourceDocumentType || 'TAX_INVOICE',
      data.sourceDocumentId || null,
      data.sourceDocumentNumber || null,
      data.transactionDate,
      data.direction,
      data.partyType || null,
      data.partyId || null,
      data.jurisdictionId || null,
      data.taxGroupId || null,
      data.currencyCode || 'PKR',
      data.functionalCurrency || 'PKR',
      data.exchangeRate || '1.00000000',
      data.baseAmount,
      data.taxableAmount,
      data.exemptAmount || '0.0000',
      data.taxAmount,
      data.withholdingAmount || '0.0000',
      data.grossAmount,
      data.notes || null,
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );

  const tx = rows[0];
  for (const line of data.lines || []) {
    await client.query(
      `INSERT INTO tax_transaction_lines (
         organization_id, tax_transaction_id, line_number, tax_code_id,
         tax_rate_version_id, exemption_id, tax_code_snapshot, tax_category_snapshot,
         rate_percent_snapshot, is_inclusive_snapshot, rounding_mode_snapshot,
         rounding_precision_snapshot, gl_account_id, base_amount, taxable_amount,
         exempt_amount, tax_amount, withholding_amount
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6, $7, $8,
         $9, $10, $11,
         $12, $13, $14, $15,
         $16, $17, $18
       )`,
      [
        data.organizationId,
        tx.id,
        line.lineNumber,
        line.taxCodeId,
        line.taxRateVersionId,
        line.exemptionId || null,
        line.taxCodeSnapshot,
        line.taxCategorySnapshot,
        line.ratePercentSnapshot,
        Boolean(line.isInclusiveSnapshot),
        line.roundingModeSnapshot,
        Number(line.roundingPrecisionSnapshot),
        line.glAccountId || null,
        line.baseAmount,
        line.taxableAmount,
        line.exemptAmount || '0.0000',
        line.taxAmount,
        line.withholdingAmount || '0.0000'
      ]
    );
  }
  const insertedLines = await listTaxTransactionLines(client, data.organizationId, tx.id);
  return mapTaxTransaction(tx, insertedLines);
}

async function findTaxTransactionById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT * FROM tax_transactions WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  if (!rows[0]) return null;
  const lines = await listTaxTransactionLines(client, organizationId, id);
  return mapTaxTransaction(rows[0], lines);
}

async function listTaxTransactions(
  client,
  organizationId,
  {
    fromDate = null,
    toDate = null,
    jurisdictionId = null,
    companyId = null,
    direction = null,
    status = null,
    includeLines = false,
    limit = 100
  } = {}
) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (fromDate) {
    params.push(fromDate);
    where.push(`transaction_date >= $${params.length}::date`);
  }
  if (toDate) {
    params.push(toDate);
    where.push(`transaction_date <= $${params.length}::date`);
  }
  if (jurisdictionId) {
    params.push(jurisdictionId);
    where.push(`jurisdiction_id = $${params.length}`);
  }
  if (companyId) {
    params.push(companyId);
    where.push(`company_id = $${params.length}`);
  }
  if (direction) {
    params.push(direction);
    where.push(`direction = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  params.push(Math.min(Math.max(Number(limit) || 100, 1), 500));

  const { rows } = await client.query(
    `SELECT * FROM tax_transactions
     WHERE ${where.join(' AND ')}
     ORDER BY transaction_date DESC, created_at DESC
     LIMIT $${params.length}`,
    params
  );

  if (!includeLines) {
    return rows.map((r) => mapTaxTransaction(r));
  }
  const items = [];
  for (const r of rows) {
    const lines = await listTaxTransactionLines(client, organizationId, r.id);
    items.push(mapTaxTransaction(r, lines));
  }
  return items;
}

async function markTaxTransactionPosted(
  client,
  organizationId,
  id,
  { actorUserId, glJournalEntryId }
) {
  const { rows } = await client.query(
    `UPDATE tax_transactions
     SET status = 'POSTED',
         gl_journal_entry_id = $3,
         posted_by = $4,
         posted_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, id, glJournalEntryId || null, actorUserId]
  );
  if (!rows[0]) return null;
  const lines = await listTaxTransactionLines(client, organizationId, id);
  return mapTaxTransaction(rows[0], lines);
}

async function markTaxTransactionReversed(
  client,
  organizationId,
  id,
  { actorUserId, reversalJournalEntryId, reason }
) {
  const { rows } = await client.query(
    `UPDATE tax_transactions
     SET status = 'REVERSED',
         reversal_journal_entry_id = $3,
         reversed_by = $4,
         reversed_at = NOW(),
         reversal_reason = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, id, reversalJournalEntryId || null, actorUserId, reason]
  );
  if (!rows[0]) return null;
  const lines = await listTaxTransactionLines(client, organizationId, id);
  return mapTaxTransaction(rows[0], lines);
}

module.exports = {
  listExemptions,
  findExemptionById,
  findApplicableApprovedExemption,
  insertExemption,
  approveExemption,
  revokeExemption,
  listTaxTransactionLines,
  insertTaxTransaction,
  findTaxTransactionById,
  listTaxTransactions,
  markTaxTransactionPosted,
  markTaxTransactionReversed
};
