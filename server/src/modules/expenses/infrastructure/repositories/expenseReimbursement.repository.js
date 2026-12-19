'use strict';

async function insertAdvance(client, data) {
  const { rows } = await client.query(
    `INSERT INTO expense_advances (
       organization_id, company_id, branch_id, cost_center_id,
       requester_user_id, advance_number, advance_date,
       currency_code, functional_currency, exchange_rate,
       amount, settled_amount, unapplied_amount, purpose,
       bank_account_id, bank_tx_id, gl_journal_entry_id, status,
       idempotency_key, created_by, approved_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.costCenterId || null,
      data.requesterUserId,
      data.advanceNumber,
      data.advanceDate,
      data.currencyCode || 'PKR',
      data.functionalCurrency || 'PKR',
      data.exchangeRate || '1.00000000',
      data.amount,
      data.settledAmount || '0.0000',
      data.unappliedAmount ?? data.amount,
      data.purpose,
      data.bankAccountId || null,
      data.bankTxId || null,
      data.glJournalEntryId || null,
      data.status || 'DISBURSED',
      data.idempotencyKey || null,
      data.actorUserId || null,
      data.approvedBy || null
    ]
  );
  return rows[0];
}

async function listAdvances(
  client,
  organizationId,
  { status = null, limit = 50, offset = 0 } = {}
) {
  const params = [organizationId];
  const where = ['a.organization_id = $1'];
  if (status) {
    params.push(status);
    where.push(`a.status = $${params.length}`);
  }
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT a.*, u.email AS requester_email, u.full_name AS requester_name
     FROM expense_advances a
     LEFT JOIN users u ON u.id = a.requester_user_id
     WHERE ${where.join(' AND ')}
     ORDER BY a.advance_date DESC, a.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function findAdvanceById(client, organizationId, advanceId, forUpdate = false) {
  if (!advanceId) return null;
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM expense_advances WHERE organization_id = $1 AND id = $2 ${lock}`,
    [organizationId, advanceId]
  );
  return rows[0] || null;
}

async function findAdvanceByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM expense_advances WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function updateAdvanceSettlement(
  client,
  organizationId,
  advanceId,
  { settledAmount, unappliedAmount, status }
) {
  const { rows } = await client.query(
    `UPDATE expense_advances
     SET settled_amount = $3,
         unapplied_amount = $4,
         status = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, advanceId, settledAmount, unappliedAmount, status]
  );
  return rows[0];
}

async function reverseAdvanceRecord(
  client,
  organizationId,
  advanceId,
  { reversedBy, reversalReason, reversalJournalEntryId }
) {
  const { rows } = await client.query(
    `UPDATE expense_advances
     SET status = 'REVERSED',
         unapplied_amount = '0.0000',
         reversed_by = $3,
         reversed_at = NOW(),
         reversal_reason = $4,
         reversal_journal_entry_id = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, advanceId, reversedBy, reversalReason, reversalJournalEntryId || null]
  );
  return rows[0];
}

async function insertReimbursement(client, data) {
  const { rows } = await client.query(
    `INSERT INTO expense_reimbursements (
       organization_id, company_id, branch_id, claim_id, requester_user_id,
       reimbursement_number, payment_date, payment_method, bank_account_id,
       reference_number, currency_code, functional_currency, exchange_rate,
       amount, functional_amount, bank_tx_id, gl_journal_entry_id,
       status, notes, idempotency_key, reimbursed_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'POSTED', $18, $19, $20)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.claimId,
      data.requesterUserId,
      data.reimbursementNumber,
      data.paymentDate,
      data.paymentMethod || 'BANK_TRANSFER',
      data.bankAccountId || null,
      data.referenceNumber || null,
      data.currencyCode || 'PKR',
      data.functionalCurrency || 'PKR',
      data.exchangeRate || '1.00000000',
      data.amount,
      data.functionalAmount,
      data.bankTxId || null,
      data.glJournalEntryId || null,
      data.notes || null,
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listReimbursements(
  client,
  organizationId,
  { status = null, claimId = null, limit = 50, offset = 0 } = {}
) {
  const params = [organizationId];
  const where = ['r.organization_id = $1'];
  if (status) {
    params.push(status);
    where.push(`r.status = $${params.length}`);
  }
  if (claimId) {
    params.push(claimId);
    where.push(`r.claim_id = $${params.length}`);
  }
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT r.*, c.claim_number, c.title AS claim_title,
            ba.account_code AS bank_account_code, u.email AS requester_email
     FROM expense_reimbursements r
     INNER JOIN expense_claims c
       ON c.organization_id = r.organization_id AND c.id = r.claim_id
     LEFT JOIN bank_accounts ba
       ON ba.organization_id = r.organization_id AND ba.id = r.bank_account_id
     LEFT JOIN users u ON u.id = r.requester_user_id
     WHERE ${where.join(' AND ')}
     ORDER BY r.payment_date DESC, r.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function findReimbursementById(client, organizationId, reimbursementId, forUpdate = false) {
  const lock = forUpdate ? 'FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM expense_reimbursements WHERE organization_id = $1 AND id = $2 ${lock}`,
    [organizationId, reimbursementId]
  );
  return rows[0] || null;
}

async function reverseReimbursementRecord(
  client,
  organizationId,
  reimbursementId,
  { reversedBy, reversalReason, reversalJournalEntryId }
) {
  const { rows } = await client.query(
    `UPDATE expense_reimbursements
     SET status = 'REVERSED',
         reversed_by = $3,
         reversed_at = NOW(),
         reversal_reason = $4,
         reversal_journal_entry_id = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, reimbursementId, reversedBy, reversalReason, reversalJournalEntryId || null]
  );
  return rows[0];
}

async function queryOpenExpenseClearingSummary(client, organizationId) {
  const { rows } = await client.query(
    `SELECT
       COUNT(*) FILTER (WHERE status IN ('POSTED', 'REIMBURSED') AND gl_journal_entry_id IS NOT NULL)::int AS posted_claim_count,
       COALESCE(SUM(
         CASE
           WHEN status IN ('POSTED', 'REIMBURSED') AND gl_journal_entry_id IS NOT NULL
           THEN (reimbursable_amount - reimbursed_amount)
           ELSE 0
         END
       ), 0)::numeric(20, 4) AS open_clearing_balance,
       COALESCE(SUM(CASE WHEN status IN ('POSTED', 'REIMBURSED') THEN total_amount ELSE 0 END), 0)::numeric(20, 4) AS total_posted_spend,
       COALESCE(SUM(CASE WHEN status = 'REIMBURSED' THEN reimbursed_amount ELSE 0 END), 0)::numeric(20, 4) AS total_reimbursed
     FROM expense_claims
     WHERE organization_id = $1`,
    [organizationId]
  );
  return rows[0];
}

module.exports = {
  insertAdvance,
  listAdvances,
  findAdvanceById,
  findAdvanceByIdempotencyKey,
  updateAdvanceSettlement,
  reverseAdvanceRecord,
  insertReimbursement,
  listReimbursements,
  findReimbursementById,
  reverseReimbursementRecord,
  queryOpenExpenseClearingSummary
};
