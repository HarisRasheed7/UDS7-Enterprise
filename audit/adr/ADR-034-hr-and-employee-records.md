# ADR-034: HR & Employee Records Architecture, Privacy Controls, and Lifecycle Governance

- **Status:** Accepted
- **Date:** 2026-12-22
- **Phase Authority:** `docs/PHASES.md` (Phase 36), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 19 — HR Management), `docs/modules/23-MODULES-SPECIFICATION.md` (Modules 18 & 19), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 36 & 37), `docs/13-DATA-MODEL.md` (#67 & #68), `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` (#62)

## Context

Phase 36 establishes shared employee master data, organizational placements, reporting hierarchies, positions/designations, skills, emergency contacts, contracts, compensation packages, HR document links, and governed employment lifecycle events across UDS7 Enterprise.

## Key Architectural Decisions

1. **Identity Separation (`employees` vs `users`):**
   - Per `docs/13-DATA-MODEL.md` (#68), `employees.user_id` is an optional FK to `users(id)` so personnel records (warehouse workers, contractors, store staff) can exist without granting interactive system login credentials.

2. **Reuse of Organizational Master Data (`departments`, `companies`, `branches`, `documents`):**
   - Employee placements link directly to `departments(organization_id, id)` created in migration `0004` rather than duplicating department master tables. Employee documents reference `documents(organization_id, id)` created in migration `0008`.

3. **Strict Field-Level RBAC Privacy Masking:**
   - Holding `hr.employees.basic_view` grants access only to non-sensitive directory attributes (`employeeCode`, `fullName`, `workEmail`, `workPhone`, `department`, `position`, `manager`, `employmentType`, `employmentStatus`, `hireDate`).
   - Sensitive PII (`nationalIdNumber`, `dateOfBirth`, `personalEmail`, `personalPhone`, `homeAddress`, emergency contacts), banking details (`bankName`, `bankAccountNumber`, `bankIban`), compensation records (`baseSalary`, `allowancesAmount`, `PKR` `NUMERIC(20, 4)`), and employee document links are stripped/omitted unless the actor also holds the corresponding `hr.employees.personal_view`, `hr.employees.bank_view`, `hr.employees.compensation_view`, or `hr.employees.document_view` permission.

4. **Governed Lifecycle Transitions & Segregation of Duties:**
   - Employment changes (`HIRE`, `PROBATION_CONFIRM`, `TRANSFER`, `PROMOTION`, `COMPENSATION_CHANGE`, `LEAVE_STATUS`, `SUSPENSION`, `TERMINATION`, `REHIRE`) follow `DRAFT -> SUBMITTED -> APPROVED -> APPLIED` (or `REJECTED`) transitions with maker-checker enforcement (`SOD_HR_LIFECYCLE_APPROVAL`) preventing requesters from self-approving.
   - PostgreSQL immutability triggers prevent modification or deletion of `APPLIED` lifecycle events and append-only `hr_audit_events`.

5. **PostgreSQL Multi-Tenant Enforcement:**
   - All 11 Phase 36 tables enforce `FORCE ROW LEVEL SECURITY` scoped by `app.current_organization_id()` with composite tenant foreign keys `(organization_id, id)`.
