-- 0030_init_tax_configuration_and_processing.down.sql

DROP TABLE IF EXISTS tax_idempotency_records CASCADE;
DROP TABLE IF EXISTS tax_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_tax_event_immutability();

DROP TABLE IF EXISTS tax_transaction_lines CASCADE;
DROP TABLE IF EXISTS tax_transactions CASCADE;
DROP FUNCTION IF EXISTS app.enforce_tax_tx_immutability();

DROP TABLE IF EXISTS tax_exemptions CASCADE;
DROP TABLE IF EXISTS tax_group_items CASCADE;
DROP TABLE IF EXISTS tax_groups CASCADE;
DROP TABLE IF EXISTS tax_rate_versions CASCADE;
DROP TABLE IF EXISTS tax_codes CASCADE;
DROP TABLE IF EXISTS tax_jurisdictions CASCADE;
DROP TABLE IF EXISTS tax_sequence_counters CASCADE;

DELETE FROM sod_policies
WHERE code IN (
  'SOD_TAX_EXEMPTION_APPROVAL',
  'SOD_TAX_POST_MAKER_CHECKER'
);

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code LIKE 'finance.tax.%'
);

DELETE FROM permissions WHERE code LIKE 'finance.tax.%';
