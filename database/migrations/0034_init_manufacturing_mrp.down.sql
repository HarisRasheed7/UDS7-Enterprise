-- 0034_init_manufacturing_mrp.down.sql

DROP TABLE IF EXISTS mfg_idempotency_records CASCADE;
DROP TABLE IF EXISTS mfg_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_mfg_audit_event_immutability() CASCADE;
DROP TABLE IF EXISTS mfg_mrp_suggestions CASCADE;
DROP TABLE IF EXISTS mfg_mrp_runs CASCADE;
DROP TABLE IF EXISTS mfg_order_rework_requests CASCADE;
DROP TABLE IF EXISTS mfg_order_outputs CASCADE;
DROP TABLE IF EXISTS mfg_order_operations CASCADE;
DROP TABLE IF EXISTS mfg_order_material_lines CASCADE;
DROP TABLE IF EXISTS mfg_production_orders CASCADE;
DROP TABLE IF EXISTS mfg_routing_operations CASCADE;
DROP TABLE IF EXISTS mfg_routings CASCADE;
DROP TABLE IF EXISTS mfg_work_centers CASCADE;
DROP TABLE IF EXISTS mfg_control_settings CASCADE;
DROP TABLE IF EXISTS mfg_sequence_counters CASCADE;

DELETE FROM sod_policies WHERE code = 'SOD_MFG_ORDER_APPROVAL';
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'mfg.%');
DELETE FROM permissions WHERE code LIKE 'mfg.%';
