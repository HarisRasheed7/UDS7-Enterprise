BEGIN;

DROP TABLE IF EXISTS hr_idempotency_records CASCADE;
DROP TABLE IF EXISTS hr_audit_events CASCADE;
DROP TABLE IF EXISTS employee_lifecycle_events CASCADE;
DROP TABLE IF EXISTS employee_documents CASCADE;
DROP TABLE IF EXISTS employee_skills CASCADE;
DROP TABLE IF EXISTS employee_contracts_compensations CASCADE;
DROP TABLE IF EXISTS employee_emergency_contacts CASCADE;
DROP TABLE IF EXISTS employees CASCADE;
DROP TABLE IF EXISTS hr_skills CASCADE;
DROP TABLE IF EXISTS hr_positions CASCADE;
DROP TABLE IF EXISTS hr_sequence_counters CASCADE;

DROP FUNCTION IF EXISTS app.enforce_hr_event_immutability() CASCADE;
DROP FUNCTION IF EXISTS app.enforce_hr_lifecycle_immutability() CASCADE;

DELETE FROM sod_policies WHERE code = 'SOD_HR_LIFECYCLE_APPROVAL';
DELETE FROM role_permissions
WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'hr.employees.%');
DELETE FROM permissions WHERE code LIKE 'hr.employees.%';
DELETE FROM roles WHERE code = 'HR_MANAGER' AND is_system = TRUE;

COMMIT;
