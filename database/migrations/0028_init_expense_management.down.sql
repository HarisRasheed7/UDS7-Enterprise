-- 0028_init_expense_management.down.sql

DROP TABLE IF EXISTS expense_idempotency_records CASCADE;
DROP TABLE IF EXISTS expense_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_expense_event_immutability();

DROP TABLE IF EXISTS expense_reimbursements CASCADE;
DROP FUNCTION IF EXISTS app.enforce_expense_reimbursement_immutability();

DROP TABLE IF EXISTS expense_claim_lines CASCADE;
DROP TABLE IF EXISTS expense_claims CASCADE;
DROP FUNCTION IF EXISTS app.enforce_expense_claim_immutability();

DROP TABLE IF EXISTS expense_advances CASCADE;
DROP TABLE IF EXISTS expense_categories CASCADE;
DROP TABLE IF EXISTS expense_cost_centers CASCADE;
DROP TABLE IF EXISTS expense_control_settings CASCADE;
DROP TABLE IF EXISTS expense_sequence_counters CASCADE;

DELETE FROM sod_policies
WHERE code IN (
  'SOD_EXPENSE_CLAIM_APPROVAL',
  'SOD_EXPENSE_REIMBURSEMENT_RELEASE',
  'SOD_EXPENSE_APPROVER_REIMBURSEMENT'
);

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code LIKE 'finance.expenses.%'
);

DELETE FROM permissions WHERE code LIKE 'finance.expenses.%';
