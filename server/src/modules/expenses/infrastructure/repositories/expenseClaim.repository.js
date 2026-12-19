'use strict';

async function insertClaim(client, data) {
  const { rows } = await client.query(
    `INSERT INTO expense_claims (
       organization_id, company_id, branch_id, cost_center_id, advance_id,
       requester_user_id, claim_number, claim_type, claim_date, title, project_code,
       currency_code, functional_currency, exchange_rate,
       net_amount, tax_amount, total_amount, functional_total_amount,
       advance_applied_amount, reimbursable_amount, status, notes, idempotency_key,
       created_by, submitted_by, submitted_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
       $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26
     )
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.costCenterId || null,
      data.advanceId || null,
      data.requesterUserId,
      data.claimNumber,
      data.claimType || 'EMPLOYEE_REIMBURSEMENT',
      data.claimDate,
      data.title,
      data.projectCode || null,
      data.currencyCode || 'PKR',
      data.functionalCurrency || 'PKR',
      data.exchangeRate || '1.00000000',
      data.netAmount,
      data.taxAmount || '0.0000',
      data.totalAmount,
      data.functionalTotalAmount,
      data.advanceAppliedAmount || '0.0000',
      data.reimbursableAmount,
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

async function insertClaimLines(client, organizationId, claimId, lines) {
  const inserted = [];
  for (const line of lines) {
    const { rows } = await client.query(
      `INSERT INTO expense_claim_lines (
         organization_id, claim_id, line_number, expense_date, category_id,
         cost_center_id, gl_account_id, description, merchant_name, is_mileage,
         quantity, unit_price, net_amount, tax_rate_pct, tax_amount, total_amount,
         receipt_document_id, receipt_reference, project_code
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       RETURNING *`,
      [
        organizationId,
        claimId,
        line.lineNumber,
        line.expenseDate,
        line.categoryId,
        line.costCenterId || null,
        line.glAccountId,
        line.description,
        line.merchantName || null,
        Boolean(line.isMileage),
        line.quantity,
        line.unitPrice,
        line.netAmount,
        line.taxRatePct ?? 0,
        line.taxAmount,
        line.totalAmount,
        line.receiptDocumentId || null,
        line.receiptReference || null,
        line.projectCode || null
      ]
    );
    inserted.push(rows[0]);
  }
  return inserted;
}

async function deleteClaimLines(client, organizationId, claimId) {
  await client.query(
    `DELETE FROM expense_claim_lines WHERE organization_id = $1 AND claim_id = $2`,
    [organizationId, claimId]
  );
}

async function updateClaimHeader(client, organizationId, claimId, data) {
  const { rows } = await client.query(
    `UPDATE expense_claims
     SET cost_center_id = $3,
         advance_id = $4,
         claim_date = $5,
         title = $6,
         project_code = $7,
         net_amount = $8,
         tax_amount = $9,
         total_amount = $10,
         functional_total_amount = $11,
         advance_applied_amount = $12,
         reimbursable_amount = $13,
         notes = $14,
         revision_no = COALESCE($15, revision_no),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      claimId,
      data.costCenterId ?? null,
      data.advanceId ?? null,
      data.claimDate,
      data.title,
      data.projectCode ?? null,
      data.netAmount,
      data.taxAmount,
      data.totalAmount,
      data.functionalTotalAmount,
      data.advanceAppliedAmount,
      data.reimbursableAmount,
      data.notes ?? null,
      data.revisionNo ?? null
    ]
  );
  return rows[0];
}

async function findClaimById(client, organizationId, claimId, forUpdate = false) {
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM expense_claims WHERE organization_id = $1 AND id = $2 ${lock}`,
    [organizationId, claimId]
  );
  return rows[0] || null;
}

async function findClaimByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM expense_claims WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function listClaimLines(client, organizationId, claimId) {
  const { rows } = await client.query(
    `SELECT l.*, cat.code AS category_code, cat.name AS category_name,
            cc.code AS cost_center_code, g.account_code AS gl_account_code
     FROM expense_claim_lines l
     INNER JOIN expense_categories cat
       ON cat.organization_id = l.organization_id AND cat.id = l.category_id
     LEFT JOIN expense_cost_centers cc
       ON cc.organization_id = l.organization_id AND cc.id = l.cost_center_id
     INNER JOIN gl_accounts g
       ON g.organization_id = l.organization_id AND g.id = l.gl_account_id
     WHERE l.organization_id = $1 AND l.claim_id = $2
     ORDER BY l.line_number ASC`,
    [organizationId, claimId]
  );
  return rows;
}

async function listClaims(
  client,
  organizationId,
  {
    status = null,
    claimType = null,
    costCenterId = null,
    requesterUserId = null,
    q = null,
    limit = 50,
    offset = 0
  } = {}
) {
  const params = [organizationId];
  const where = ['c.organization_id = $1'];
  if (status) {
    params.push(status);
    where.push(`c.status = $${params.length}`);
  }
  if (claimType) {
    params.push(claimType);
    where.push(`c.claim_type = $${params.length}`);
  }
  if (costCenterId) {
    params.push(costCenterId);
    where.push(`c.cost_center_id = $${params.length}`);
  }
  if (requesterUserId) {
    params.push(requesterUserId);
    where.push(`c.requester_user_id = $${params.length}`);
  }
  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    where.push(
      `(LOWER(c.claim_number) LIKE $${params.length} OR LOWER(c.title) LIKE $${params.length})`
    );
  }
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT c.*, cc.code AS cost_center_code, cc.name AS cost_center_name,
            u.email AS requester_email, u.full_name AS requester_name
     FROM expense_claims c
     LEFT JOIN expense_cost_centers cc
       ON cc.organization_id = c.organization_id AND cc.id = c.cost_center_id
     LEFT JOIN users u ON u.id = c.requester_user_id
     WHERE ${where.join(' AND ')}
     ORDER BY c.claim_date DESC, c.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function transitionClaimStatus(client, organizationId, claimId, patch) {
  const sets = ['status = $3', 'version = version + 1'];
  const params = [organizationId, claimId, patch.status];

  const fieldMap = {
    submittedBy: 'submitted_by',
    submittedAt: 'submitted_at',
    approvedBy: 'approved_by',
    approvedAt: 'approved_at',
    rejectedBy: 'rejected_by',
    rejectedAt: 'rejected_at',
    decisionReason: 'decision_reason',
    postedBy: 'posted_by',
    postedAt: 'posted_at',
    glJournalEntryId: 'gl_journal_entry_id',
    reimbursedAmount: 'reimbursed_amount',
    reversedBy: 'reversed_by',
    reversedAt: 'reversed_at',
    reversalReason: 'reversal_reason',
    reversalJournalEntryId: 'reversal_journal_entry_id',
    revisionNo: 'revision_no'
  };

  for (const [key, col] of Object.entries(fieldMap)) {
    if (patch[key] !== undefined) {
      params.push(patch[key]);
      sets.push(`${col} = $${params.length}`);
    }
  }

  const { rows } = await client.query(
    `UPDATE expense_claims SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    params
  );
  return rows[0];
}

module.exports = {
  insertClaim,
  insertClaimLines,
  deleteClaimLines,
  updateClaimHeader,
  findClaimById,
  findClaimByIdempotencyKey,
  listClaimLines,
  listClaims,
  transitionClaimStatus
};
