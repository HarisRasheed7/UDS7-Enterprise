# Phase 37 Verification Report — Attendance, Leave, and Scheduling

- **Phase Authority:** `docs/PHASES.md` (Phase 37), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 20), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 20), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 38 & 39), `docs/13-DATA-MODEL.md` (#69 & #70), `ADR-035`
- **Verification Date:** 2026-12-23
- **Status:** Verified

## Summary of Delivered Scope

1. **PostgreSQL Schema (`0032_init_attendance_leave_scheduling.sql` / `.down.sql`):**
   - Seeded 7 `hr.attendance.*`, `hr.leave.*`, and `hr.payroll_snapshot.lock` permissions backfilled to system roles and added `SOD_HR_ATTENDANCE_APPROVAL` and `SOD_HR_LEAVE_APPROVAL`.
   - Added 12 `FORCE ROW LEVEL SECURITY` tables: `hr_time_sequence_counters`, `hr_shifts`, `hr_shift_schedules`, `hr_holidays`, `hr_attendance_logs`, `hr_leave_types`, `hr_leave_balances`, `hr_leave_requests`, `hr_timesheet_payroll_snapshots`, `hr_timesheet_snapshot_lines`, `hr_time_audit_events`, and `hr_time_idempotency_records`.
   - Enforced PostgreSQL immutability triggers (`app.enforce_hr_attendance_immutability`, `app.enforce_hr_time_event_immutability`).

2. **Shared RBAC & Zod Contracts (`shared/`):**
   - Added `hrAttendanceSchemas.js` and `hrLeaveSchemas.js` and updated `permissions.js` & `shared/index.js`.

3. **Backend Module (`server/src/modules/hr-time/`):**
   - Pure domain engines (`timeCalculationEngine.js`, `leaveGovernanceEngine.js`) enforcing overnight shifts, interval rounding, grace late calculation, duplicate-safe import (`external_event_id`), overlapping leave blocking, balance reservation/commit/release, SoD approvals, and locked period snapshots for Payroll consumption.

4. **Frontend `/attendance` Workspace (`client/src/app/attendance/`, `client/src/services/hrTimeService.js`):**
   - Built tabbed `/attendance` workspace (`ShiftsAttendanceTab`, `LeaveManagementTab`, `PayrollSnapshotsTab`) using CSS Modules.

5. **Verification Evidence:**
   - Unit Suite: `tests/unit/server/hrAttendanceLeaveEngine.test.js` (`3/3` tests passing)
   - Live PostgreSQL Integration Suite: `tests/integration/hr/attendanceLeaveScheduling.test.js` (`1/1` suite passing)
   - Phase Gate: `audit/verification/test_phase_37.js` (`35/35` checks)
