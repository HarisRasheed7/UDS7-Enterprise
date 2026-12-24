# Phase 38 Verification Report — Payroll

- **Phase Authority:** `docs/PHASES.md` (Phase 38), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 21), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 21 & Sec 52.5), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 40), `docs/13-DATA-MODEL.md` (#71), `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` (#62, #63, #140), `ADR-036`
- **Verification Date:** 2026-12-25
- **Status:** Verified

## Summary of Delivered Scope

1. **PostgreSQL Schema (`0033_init_payroll_management.sql` / `.down.sql`):**
   - Seeded 7 `hr.payroll.*` permissions strictly separating preparation (`HR_MANAGER`: `config_manage`, `calculate`) from review/approval and GL posting/payment (`FINANCE_MANAGER`: `approve`, `post_pay`, `reverse`) plus `SOD_PAYROLL_CALC_APPROVAL` and `SOD_PAYROLL_CALC_POST`.
   - Added 12 `FORCE ROW LEVEL SECURITY` tables defaulting to `'PKR'` and `NUMERIC(20, 4)`: `hr_payroll_sequence_counters`, `hr_payroll_control_settings`, `hr_payroll_components`, `hr_salary_structures`, `hr_salary_structure_items`, `hr_employee_loans`, `hr_pay_periods`, `hr_payroll_runs`, `hr_payslips`, `hr_payslip_lines`, `hr_payroll_audit_events`, and `hr_payroll_idempotency_records`.
   - Enforced PostgreSQL immutability triggers (`app.enforce_hr_payroll_run_immutability`, `app.enforce_hr_payroll_event_immutability`).

2. **Shared RBAC & Zod Contracts (`shared/`):**
   - Added `HR_PAYROLL_*` permissions, SoD policies, and schemas (`hrPayrollSetupSchemas.js`, `hrPayrollRunSchemas.js`).

3. **Backend Payroll Engine, GL Settlement & PDF Payslips (`server/src/modules/hr-payroll/`):**
   - Pure `decimal.js` gross-to-net calculation consuming Phase 36 contracts and Phase 37 locked timesheet snapshots, tenant-configured earnings/overtime/tax components, loan installment/termination recovery, balanced GL accrual & bank disbursement postings, formal GL reversals, audited CSV bank registers, and `pdfkit` PDF payslip downloads.

4. **Frontend `/payroll` Workspace (`client/src/app/payroll/`, `client/src/services/hrPayrollService.js`):**
   - Built tabbed `/payroll` workspace (`PayrollRunsPayslipsTab`, `PayrollSetupTab`, `LoansAuditTab`) formatted in `PKR` (`Rs`).

5. **Verification Evidence:**
   - Unit Suite: `tests/unit/server/hrPayrollEngine.test.js` (`3/3` tests passing)
   - Live PostgreSQL Integration Suite: `tests/integration/hr/payrollManagement.test.js` (`1/1` suite passing)
   - Phase Gate: `audit/verification/test_phase_38.js` (`36/36` checks)
