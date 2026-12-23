# ADR-035: Attendance, Leave, Scheduling, and Payroll Snapshot Architecture

- **Status:** Accepted
- **Date:** 2026-12-23
- **Phase Authority:** `docs/PHASES.md` (Phase 37), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 20 — Attendance & Leave), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 20), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 38 & 39), `docs/13-DATA-MODEL.md` (#69 & #70), `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md` (#62)

## Context

Phase 37 introduces configurable shifts (including overnight shifts), employee shift assignments, holiday calendars, attendance capture & deduplicated bulk imports, late/overtime calculation with configurable rounding, leave policies/balances/requests with overlap checks, and locked period snapshots for Phase 38 Payroll consumption.

## Key Architectural Decisions

1. **Shift, Timezone, Overnight & Rounding Determinism:**
   - Each shift explicitly records `start_time`, `end_time`, `is_overnight`, `break_minutes`, `grace_late_minutes`, `rounding_interval_minutes`, `overtime_threshold_minutes`, and `timezone` (default `'Asia/Karachi'`).
   - Check-in/out calculations handle midnight crossings cleanly via `TIMESTAMPTZ` durations and configurable interval rounding.

2. **Duplicate Import Idempotency & Late Correction Controls:**
   - `hr_attendance_logs` enforces `(organization_id, employee_id, external_event_id)` partial uniqueness to skip/reject replayed device/CSV clock imports cleanly.
   - Once a payroll timesheet snapshot (`hr_timesheet_payroll_snapshots`) locks a period `[period_start, period_end]`, included attendance rows transition to `LOCKED` and a PostgreSQL trigger (`app.enforce_hr_attendance_immutability`) rejects silent mutations or deletions.

3. **Leave Overlap Prevention & Balance Reservation:**
   - Leave requests reserve `pending_days` immediately upon submission, reject overlaps against active `SUBMITTED` or `APPROVED` requests for the same employee, enforce balance sufficiency unless `allow_negative_balance = TRUE`, and move `pending_days -> used_days` atomically on approval (or release on rejection/cancellation).

4. **Maker-Checker Segregation of Duties (`SOD_HR_ATTENDANCE_APPROVAL`, `SOD_HR_LEAVE_APPROVAL`):**
   - Submitter/creator cannot self-approve attendance corrections or leave requests.

5. **PostgreSQL Multi-Tenant Enforcement:**
   - All 12 Phase 37 tables enforce `FORCE ROW LEVEL SECURITY` scoped by `app.current_organization_id()` and foreign-key cleanly into `employees(organization_id, id)`.
