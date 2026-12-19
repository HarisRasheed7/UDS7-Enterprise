# Phase 33 Verification Report — Expense Management & Reimbursements

- **Phase Authority:** `docs/PHASES.md` (Phase 33), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 15 — Expense Management), `ADR-031`
- **Verification Date:** 2026-12-19
- **Status:** Verified

## Summary of Delivered Scope

1. **PostgreSQL Schema (`0028_init_expense_management.sql` / `.down.sql`):**
   - Seeded 9 `finance.expenses.*` permissions backfilled to `OWNER`, `ORG_ADMIN`, `FINANCE_MANAGER` (and `finance.expenses.view` to `VIEWER`) plus 3 Maker-Checker SoD policies (`SOD_EXPENSE_CLAIM_APPROVAL`, `SOD_EXPENSE_REIMBURSEMENT_RELEASE`, `SOD_EXPENSE_APPROVER_REIMBURSEMENT`).
   - Added 10 `FORCE ROW LEVEL SECURITY` tables defaulting to `'PKR'` and `NUMERIC(20, 4)`: `expense_sequence_counters`, `expense_control_settings`, `expense_cost_centers`, `expense_categories`, `expense_advances`, `expense_claims`, `expense_claim_lines`, `expense_reimbursements`, `expense_audit_events`, and `expense_idempotency_records`.
   - Enforced PostgreSQL immutability triggers (`app.enforce_expense_claim_immutability`, `app.enforce_expense_reimbursement_immutability`, `app.enforce_expense_event_immutability`).

2. **Shared Contracts & Domain Engines (`shared/contracts/expense*.js`, `server/src/modules/expenses/domain/`):**
   - Deterministic `decimal.js` line calculation, mileage rate computation, tax calculation, receipt threshold enforcement, per-item/monthly category caps, and cost-center budget limits.
   - Strict 3-way SoD checks (`submitter != approver != reimburser`), controlled post-approval recall-for-resubmission (`revision_no` increment), formal GL/bank reversals, and zero-variance GL reconciliation.

3. **Backend Services, APIs & Cross-Module Integration (`server/src/modules/expenses/`, `openapi.js`, `projection.js`):**
   - Integrated GL automated journal posting (`accountingService.postAutomatedEntryInTx`) and bank account disbursement/reversal synchronization (`bankingService.createAndPostLinkedBankMovementInTx`, `reverseBankTransactionInTx`).
   - Documented `/expenses/*` endpoints in OpenAPI and registered Expense navigation + Quick Create commands.

4. **Frontend Workspace (`client/src/app/expenses/`, `client/src/services/expenseService.js`):**
   - Built modular Next.js `/expenses` workspace using CSS Modules (`expenses.module.css`), design-system components (`Tabs`, `MetricCard`, `DataTable`, `PermissionGate`), and `PKR` (`Rs`) formatting via `formatCurrencyDisplay`.

5. **Verification Evidence:**
   - Unit Suite: `tests/unit/server/expensePolicyEngine.test.js` (`3/3` tests passing)
   - Live PostgreSQL Integration Suite: `tests/integration/expenses/expenseManagement.test.js` (`1/1` end-to-end suite passing)
   - Phase Gate: `audit/verification/test_phase_33.js`
