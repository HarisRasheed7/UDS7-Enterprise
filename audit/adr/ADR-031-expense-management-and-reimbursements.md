# ADR-031: Phase 33 — Expense Management & Reimbursements

- **Status:** Accepted
- **Date:** 2026-12-19
- **Authority:** `docs/PHASES.md` (Phase 33), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 15 — Expense Management), `docs/features/25-FEATURE-SPECIFICATION.md`, `ADR-027`, `ADR-029`, `ADR-030`

## Context

Phase 33 establishes the authoritative **Expense Management & Reimbursements (`expense_*`)** subledger integrated with Phase 29 Accounting Core & General Ledger (`gl_*`), Phase 32 Cash & Banking (`bank_*`), and Phase 14 Document Management (`documents` receipt attachments). Enterprises require controlled employee reimbursements, corporate card/petty cash expenses, mileage claims, employee advances, configurable category and cost-center/project rules, strict Segregation of Duties across submission, approval, and payout, controlled post-approval resubmission/reversal, and zero-variance GL control reconciliation defaulting to **PKR (`Rs`)**.

## Decisions

1. **Expense Governance, Categories & Cost Centers (`expense_control_settings`, `expense_categories`, `expense_cost_centers`):**
   - Organization-level `expense_control_settings` binds Reimbursable Expense Clearing/Payable, Advances, Tax Receivable, Cash Clearing, and default Expense GL accounts, `default_currency` (`PKR`), `require_receipt_above` threshold, and `block_over_limit` policy.
   - `expense_categories` binds each expense type (`TRAVEL`, `MEALS`, `LODGING`, `MILEAGE`, `OFFICE_SUPPLIES`, `UTILITIES`, `SOFTWARE`, `CORPORATE_CARD`, `OTHER`) to an Expense GL account, optional per-item / monthly cap, receipt requirement flag, mileage rate per km, and default tax rate.
   - `expense_cost_centers` tracks `COST_CENTER`, `PROJECT`, and `DEPARTMENT` spend allocations and budget caps using `NUMERIC(20, 4)` arithmetic (`decimal.js`).
2. **Expense Claims, Mileage, Receipt Verification & Controlled Post-Approval Revision (`expense_claims`, `expense_claim_lines`):**
   - Claims validate line math (`net + tax = total`), mileage rates (`distanceKm * ratePerKm`), receipt requirements above category/org thresholds (`receiptDocumentId` or `receiptReference`), and category/cost-center caps.
   - Edits to already-approved claims are prohibited in place; approved (unposted) claims must follow controlled **recall-for-resubmission** (`POST /api/v1/expenses/claims/:id/resubmit`), which increments `revision_no`, returns the claim to `RETURNED`/`DRAFT` cleanly, and preserves append-only audit history. Once `POSTED` or `REIMBURSED`, only formal **reversal** (`POST /api/v1/expenses/claims/:id/reverse`) is permitted.
3. **Three-Way Segregation of Duties (`SOD_EXPENSE_*`):**
   - `SOD_EXPENSE_CLAIM_APPROVAL`: Submitter cannot approve their own claim.
   - `SOD_EXPENSE_REIMBURSEMENT_RELEASE`: Submitter cannot release their own reimbursement payout.
   - `SOD_EXPENSE_APPROVER_REIMBURSEMENT`: Claim approver cannot release reimbursement payout for the claim they approved.
4. **Advances, GL Posting, Cash/Bank Reimbursement & Reconciliation (`expense_advances`, `expense_reimbursements`):**
   - Approved claims post balanced double-entry GL journals (`accountingService.createJournalInTx` + `postJournalInTx`: Dr Expense + Tax Receivable, Cr Reimbursable Payable / Advances / Corporate Clearing).
   - Reimbursements settle remaining `reimbursable_amount`, post GL settlement + linked `bank_transactions` outflow where a `bankAccountId` is provided, and update `expense_cost_centers.spent_amount`.
   - `GET /api/v1/expenses/reconcile` verifies zero-variance between open/posted expense clearing subledger balances and the Expense Clearing GL control account.
5. **Multi-Tenant `FORCE ROW LEVEL SECURITY` & Append-Only Audit:**
   - All 10 Phase 33 tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()` and database immutability triggers (`app.enforce_expense_claim_immutability`, `app.enforce_expense_reimbursement_immutability`, `app.enforce_expense_event_immutability`).
