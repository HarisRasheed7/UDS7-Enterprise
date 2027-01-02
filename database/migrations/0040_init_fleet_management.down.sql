-- 0040_init_fleet_management.down.sql

DROP TABLE IF EXISTS fleet_idempotency_records CASCADE;
DROP TRIGGER IF EXISTS trg_fleet_audit_events_immutable ON fleet_audit_events;
DROP FUNCTION IF EXISTS app.enforce_fleet_audit_event_immutability() CASCADE;
DROP TABLE IF EXISTS fleet_audit_events CASCADE;
DROP TABLE IF EXISTS fleet_maintenance_schedules CASCADE;
DROP TABLE IF EXISTS fleet_fuel_and_expenses CASCADE;
DROP TABLE IF EXISTS fleet_inspections_and_incidents CASCADE;
DROP TABLE IF EXISTS fleet_trips CASCADE;
DROP TABLE IF EXISTS fleet_assignments CASCADE;
DROP TABLE IF EXISTS fleet_drivers CASCADE;
DROP TABLE IF EXISTS fleet_vehicle_documents CASCADE;
DROP TABLE IF EXISTS fleet_vehicles CASCADE;
DROP TABLE IF EXISTS fleet_compliance_rules CASCADE;
DROP TABLE IF EXISTS fleet_sequence_counters CASCADE;

DELETE FROM sod_policies WHERE code = 'SOD_FLEET_EXPENSE_APPROVAL';

DELETE FROM role_permissions
WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'fleet.%');

DELETE FROM permissions WHERE code LIKE 'fleet.%';
