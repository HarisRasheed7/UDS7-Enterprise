-- 0037_init_quality_management.down.sql

DROP TABLE IF EXISTS qm_idempotency_records CASCADE;
DROP TABLE IF EXISTS qm_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_qm_audit_event_immutability() CASCADE;
DROP TABLE IF EXISTS qm_corrective_actions CASCADE;
DROP TABLE IF EXISTS qm_nonconformance_reports CASCADE;
DROP TABLE IF EXISTS qm_quality_holds CASCADE;
DROP TABLE IF EXISTS qm_inspection_results CASCADE;
DROP TABLE IF EXISTS qm_quality_inspections CASCADE;
DROP TABLE IF EXISTS qm_inspection_checkpoints CASCADE;
DROP TABLE IF EXISTS qm_inspection_plans CASCADE;
DROP TABLE IF EXISTS qm_sequence_counters CASCADE;

DELETE FROM sod_policies WHERE code = 'SOD_QUALITY_DISPOSITION_APPROVAL';
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'quality.%');
DELETE FROM permissions WHERE code LIKE 'quality.%';
