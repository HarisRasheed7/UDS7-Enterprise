BEGIN;

DROP TABLE IF EXISTS hr_payroll_idempotency_records CASCADE;
DROP TABLE IF EXISTS hr_payroll_audit_events CASCADE;
DROP TABLE IF EXISTS hr_payslip_lines CASCADE;
DROP TABLE IF EXISTS hr_payslips CASCADE;
DROP TABLE IF EXISTS hr_payroll_runs CASCADE;
DROP TABLE IF EXISTS hr_pay_periods CASCADE;
DROP TABLE IF EXISTS hr_employee_loans CASCADE;
DROP TABLE IF EXISTS hr_salary_structure_items CASCADE;
DROP TABLE IF EXISTS hr_salary_structures CASCADE;
DROP TABLE IF EXISTS hr_payroll_components CASCADE;
DROP TABLE IF EXISTS hr_payroll_control_settings CASCADE;
DROP TABLE IF EXISTS hr_payroll_sequence_counters CASCADE;

DROP FUNCTION IF EXISTS app.enforce_hr_payroll_event_immutability() CASCADE;
DROP FUNCTION IF EXISTS app.enforce_hr_payroll_run_immutability() CASCADE;

DELETE FROM sod_policies WHERE code IN ('SOD_PAYROLL_CALC_APPROVAL', 'SOD_PAYROLL_CALC_POST');
DELETE FROM role_permissions
WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'hr.payroll.%');
DELETE FROM permissions WHERE code LIKE 'hr.payroll.%';

COMMIT;
