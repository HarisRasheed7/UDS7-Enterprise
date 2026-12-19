-- 0029_init_budgeting_and_cost_controls.down.sql

DROP TABLE IF EXISTS budget_idempotency_records CASCADE;
DROP TABLE IF EXISTS budget_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_budget_event_immutability();

DROP TABLE IF EXISTS budget_forecasts CASCADE;

DROP TABLE IF EXISTS budget_consumptions CASCADE;
DROP FUNCTION IF EXISTS app.enforce_budget_consumption_immutability();

DROP TABLE IF EXISTS budget_allocations CASCADE;
DROP TABLE IF EXISTS budget_versions CASCADE;
DROP FUNCTION IF EXISTS app.enforce_budget_version_immutability();

DROP TABLE IF EXISTS budgets CASCADE;
DROP TABLE IF EXISTS budget_control_policies CASCADE;
DROP TABLE IF EXISTS budget_sequence_counters CASCADE;

DELETE FROM sod_policies
WHERE code = 'SOD_BUDGET_VERSION_APPROVAL';

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code LIKE 'finance.budgeting.%'
);

DELETE FROM permissions WHERE code LIKE 'finance.budgeting.%';

