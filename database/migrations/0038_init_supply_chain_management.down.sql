-- 0038_init_supply_chain_management.down.sql

DROP TABLE IF EXISTS scm_idempotency_records CASCADE;
DROP TABLE IF EXISTS scm_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_scm_audit_event_immutability() CASCADE;
DROP TABLE IF EXISTS scm_kpi_snapshots CASCADE;
DROP TABLE IF EXISTS scm_supply_risks CASCADE;
DROP TABLE IF EXISTS scm_supplier_scorecards CASCADE;
DROP TABLE IF EXISTS scm_replenishment_recommendations CASCADE;
DROP TABLE IF EXISTS scm_replenishment_runs CASCADE;
DROP TABLE IF EXISTS scm_replenishment_policies CASCADE;
DROP TABLE IF EXISTS scm_sequence_counters CASCADE;

DELETE FROM sod_policies WHERE code = 'SOD_SCM_RECOMMENDATION_APPROVAL';
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'scm.%');
DELETE FROM permissions WHERE code LIKE 'scm.%';
