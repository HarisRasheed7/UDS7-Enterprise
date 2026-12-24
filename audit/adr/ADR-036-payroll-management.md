# ADR-036: Payroll Calculation, Approval Segregation, Payslip Snapshots, and GL Settlement

- **Status:** Accepted
- **Date:** 2026-12-25
- **Phase Authority:** `docs/PHASES.md` (Phase 38), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 21 — Payroll Management), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 21 & Sec 52.5), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 40), `docs/13-DATA-MODEL.md` (#71), `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` (#62, #63, #140)

## Context

Phase 38 implements controlled payroll calculation, review/approval, payslip generation, statutory/loan deductions, and double-entry financial settlement integrated with Phase 36 HR contracts, Phase 37 locked timesheet snapshots, and Phase 29 Accounting GL.

## Key Architectural Decisions

1. **Tenant-Configured Rules Only (Zero Inferred Statutory Defaults):**
   - Earnings, allowances, overtime hourly multipliers, bonuses, tax withholding rules, and deductions are defined explicitly per tenant in `hr_payroll_components` and `hr_salary_structures`. No country-specific statutory rates are hardcoded.

2. **Three-Way Role & Permission Separation (`26-USER-ROLES` #63 & #140):**
   - Separate permissions govern preparation/calculation (`hr.payroll.calculate`), financial/management approval (`hr.payroll.approve`), and GL posting / payment disbursement (`hr.payroll.post_pay`).
   - `HR_MANAGER` prepares and calculates payroll runs; `FINANCE_MANAGER` approves, posts to GL, and disburses settlements; PostgreSQL and domain checks enforce `SOD_PAYROLL_CALC_APPROVAL` and `SOD_PAYROLL_APPROVE_POST` / `SOD_PAYROLL_CALC_POST`.

3. **Immutable Calculation Snapshots & Reruns:**
   - Recalculating a `DRAFT` or `CALCULATED` payroll run cleanly replaces unapproved draft payslips from current approved inputs (`employees`, active `PKR` contracts, `LOCKED` Phase 37 `hr_timesheet_payroll_snapshots`, `hr_employee_loans`).
   - Once `POSTED`, `PAID`, or `REVERSED`, a PostgreSQL trigger (`app.enforce_hr_payroll_run_immutability`) prevents tampering with run totals or payslip snapshot lines. Corrections occur only via formal reversal (`REVERSED`) or `OFF_CYCLE` / `ADJUSTMENT` / `TERMINATION_SETTLEMENT` runs.

4. **Balanced Double-Entry GL Settlement (`NUMERIC(20, 4)` + `decimal.js`):**
   - Posting accrues `DEBIT Payroll Expense (Gross)` against `CREDIT Tax Withheld Payable`, `CREDIT Employee Loan Receivable`, `CREDIT Other Deductions Payable`, and `CREDIT Net Payroll Payable` with exact zero variance. Paying settles `DEBIT Net Payroll Payable / CREDIT Bank GL Account`.

5. **Official PDF Payslips (`pdfkit`) & Audit Exports (`csv` / `.xlsx`):**
   - Generates binary PDF payslips per employee from immutable `hr_payslips` + `hr_payslip_lines` snapshots and audited CSV/XLSX bank payment registers.
