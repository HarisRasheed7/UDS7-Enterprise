-- 0039_init_logistics_delivery_shipment.down.sql

DROP TABLE IF EXISTS log_idempotency_records CASCADE;
DROP TABLE IF EXISTS log_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_log_audit_event_immutability() CASCADE;
DROP TABLE IF EXISTS log_proof_of_delivery CASCADE;
DROP TABLE IF EXISTS log_tracking_events CASCADE;
DROP TABLE IF EXISTS log_shipment_lines CASCADE;
DROP TABLE IF EXISTS log_shipments CASCADE;
DROP TABLE IF EXISTS log_routes CASCADE;
DROP TABLE IF EXISTS log_carriers CASCADE;
DROP TABLE IF EXISTS log_sequence_counters CASCADE;

DELETE FROM sod_policies WHERE code = 'SOD_LOGISTICS_DELIVERY_HANDOFF';
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'logistics.%');
DELETE FROM permissions WHERE code LIKE 'logistics.%';
