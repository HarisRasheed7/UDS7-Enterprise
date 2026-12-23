BEGIN;

DROP TABLE IF EXISTS hr_time_idempotency_records CASCADE;
DROP TABLE IF EXISTS hr_time_audit_events CASCADE;
DROP TABLE IF EXISTS hr_timesheet_snapshot_lines CASCADE;
DROP TABLE IF EXISTS hr_timesheet_payroll_snapshots CASCADE;
DROP TABLE IF EXISTS hr_leave_requests CASCADE;
DROP TABLE IF EXISTS hr_leave_balances CASCADE;
DROP TABLE IF EXISTS hr_leave_types CASCADE;
DROP TABLE IF EXISTS hr_attendance_logs CASCADE;
DROP TABLE IF EXISTS hr_holidays CASCADE;
DROP TABLE IF EXISTS hr_shift_schedules CASCADE;
DROP TABLE IF EXISTS hr_shifts CASCADE;
DROP TABLE IF EXISTS hr_time_sequence_counters CASCADE;

DROP FUNCTION IF EXISTS app.enforce_hr_time_event_immutability() CASCADE;
DROP FUNCTION IF EXISTS app.enforce_hr_attendance_immutability() CASCADE;

DELETE FROM sod_policies WHERE code IN ('SOD_HR_ATTENDANCE_APPROVAL', 'SOD_HR_LEAVE_APPROVAL');
DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions
  WHERE code LIKE 'hr.attendance.%'
     OR code LIKE 'hr.leave.%'
     OR code = 'hr.payroll_snapshot.lock'
);
DELETE FROM permissions
WHERE code LIKE 'hr.attendance.%'
   OR code LIKE 'hr.leave.%'
   OR code = 'hr.payroll_snapshot.lock';

COMMIT;
