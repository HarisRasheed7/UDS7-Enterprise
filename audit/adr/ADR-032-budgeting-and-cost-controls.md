# ADR-032: Phase 34 — Budgeting & Cost Controls

- **Status:** Accepted
- **Date:** 2026-12-19
- **Authority:** `docs/PHASES.md` (Phase 34), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 17 — Budget & Financial Planning), `docs/02-PRODUCT-REQUIREMENTS.md` (Sec 9, 17), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 16 — Budgeting), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 34 — Budget Features), `docs/12-WORKFLOW-APPROVAL-ENGINE.md` (Sec 87–88), `docs/13-DATA-MODEL.md` (#65 Budget Model, #66 Cost/Profit Centers), `docs/14-API-SPECIFICATION.md` (`BUDGET_EXCEEDED` 422), `docs/19-REPORTING-BI.md` (Sec 51–56, 87 — Budget vs Actual & Variance), `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` (Sec 226–228 — Cross-Module & Project Budget Isolation), `ADR-027`, `ADR-031`

## Context

Phase 34 establishes the authoritative **Budgeting & Cost Controls (`budget_*`)** module aligned with the PRD (*Budget & Financial Planning*) and every canonical platform specification (`12-WORKFLOW`, `13-DATA-MODEL`, `14-API`, `19-REPORTING-BI`, `23-MODULES`, `25-FEATURE`, `26-USER-ROLES-PERMISSIONS`). Enterprises require multi-dimensional annual, departmental, cost-center, account, project, and fiscal-period budgets defaulting to **PKR (`Rs`)**, governed version lifecycles with Maker-Checker Segregation of Duties, immutable approved/active budget baselines with controlled revision cloning, reproducible Actual-vs-Budget variance computed from posted GL (`gl_ledger_postings`) and Expense data, traceable operational consumption/commitment logs (supporting Purchasing/Expense budget gates), forecast scenario modeling, and explicit configurable threshold enforcement (`NONE`, `WARN`, `BLOCK` — never inferred).

## Decisions

1. **Multi-Dimensional Budgets & Controlled Version Lifecycle (`budgets`, `budget_versions`, `budget_allocations`):**
   - `budgets` capture multi-dimensional scope (`ORGANIZATION`, `COMPANY`, `BRANCH`, `DEPARTMENT`, `COST_CENTER`, `PROJECT`, `ACCOUNT`, `OPERATIONAL`) with soft lifecycle (`ACTIVE` / `ARCHIVED`), configurable numbering (`BDG-000001`), and `active_version_id`.
   - `budget_versions` follow `DRAFT -> SUBMITTED -> APPROVED -> ACTIVE` (with `RETURNED` / `REJECTED` / `SUPERSEDED` / `ARCHIVED`). Approved, Active, and Superseded versions are protected by PostgreSQL trigger `app.enforce_budget_version_immutability()`. Amendments require creating a controlled **revision** (`POST /api/v1/budgeting/budgets/:id/revisions`), cloning lines into `version_number + 1`.
   - `SOD_BUDGET_VERSION_APPROVAL` prohibits budget version creators/submitters from self-approving their own budget versions.
2. **Explicit Threshold & Enforcement Policies (`budget_control_policies`):**
   - Policies explicitly declare `enforcement_mode` (`NONE`, `WARN`, `BLOCK`), `warning_threshold_pct`, `block_threshold_pct`, and `include_commitments`. Policy behavior is never inferred without an explicit policy rule.
   - Budget breach under `BLOCK` raises HTTP `422` with `ERROR_CODES.BUDGET_EXCEEDED` (`Cannot proceed because budget is insufficient.`).
3. **Traceable Budget Consumption & Reproducible Variance (`budget_consumptions`, `GET /api/v1/budgeting/variance`, `GET /api/v1/budgeting/variance/export`):**
   - Actual expenditure is calculated deterministically from posted `gl_ledger_postings` (`functional_debit - functional_credit`) and posted Expense claims, combined with active `budget_consumptions` (`COMMITMENT`, `ACTUAL`, `RELEASE`, `REVERSAL`) via `decimal.js` `NUMERIC(20, 4)`, outputting both absolute and percentage variance per `19-REPORTING-BI.md` Sec 56.
   - Strictly honors `26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` Sec 226–228: viewing budgets/variance requires `finance.budgeting.view` without propagating GL journal or posting permissions.
4. **Forecasts & Scenario Modeling (`budget_forecasts`):**
   - Supports `BASELINE`, `OPTIMISTIC`, `CONSERVATIVE`, `STRESS_TEST`, and `CUSTOM` scenarios per budget version (`projectedTotal`, `varianceVsBudget`) per PRD Sec 17.
5. **Multi-Tenant `FORCE ROW LEVEL SECURITY` & Append-Only Audit:**
   - All 9 Phase 34 tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()` with immutable `budget_audit_events` and `budget_consumptions`.
