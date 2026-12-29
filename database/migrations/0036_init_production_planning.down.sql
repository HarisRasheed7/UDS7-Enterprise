-- 0036_init_production_planning.down.sql

DROP TABLE IF EXISTS pp_idempotency_records CASCADE;
DROP TABLE IF EXISTS pp_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_pp_audit_event_immutability() CASCADE;
DROP TABLE IF EXISTS pp_planning_exceptions CASCADE;
DROP TABLE IF EXISTS pp_capacity_allocations CASCADE;
DROP TABLE IF EXISTS pp_planned_orders CASCADE;
DROP TABLE IF EXISTS pp_production_schedules CASCADE;
DROP TABLE IF EXISTS pp_demand_plans CASCADE;
DROP TABLE IF EXISTS pp_capacity_calendars CASCADE;
DROP TABLE IF EXISTS pp_sequence_counters CASCADE;

DELETE FROM sod_policies WHERE code = 'SOD_PLANNING_SCHEDULE_APPROVAL';
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'planning.%');
DELETE FROM permissions WHERE code LIKE 'planning.%';
