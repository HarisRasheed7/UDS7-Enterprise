-- 0035_init_bill_of_materials.down.sql

ALTER TABLE mfg_production_orders
  DROP CONSTRAINT IF EXISTS fk_mfg_po_bom_revision,
  DROP CONSTRAINT IF EXISTS fk_mfg_po_bom_header,
  DROP COLUMN IF EXISTS bom_revision_snapshot,
  DROP COLUMN IF EXISTS bom_revision_id,
  DROP COLUMN IF EXISTS bom_header_id;

DROP TABLE IF EXISTS bom_idempotency_records CASCADE;
DROP TABLE IF EXISTS bom_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_bom_audit_event_immutability() CASCADE;
DROP TABLE IF EXISTS bom_line_substitutes CASCADE;
DROP TABLE IF EXISTS bom_lines CASCADE;
ALTER TABLE bom_headers DROP CONSTRAINT IF EXISTS fk_bom_headers_active_revision;
DROP TABLE IF EXISTS bom_revisions CASCADE;
DROP TABLE IF EXISTS bom_headers CASCADE;
DROP TABLE IF EXISTS bom_sequence_counters CASCADE;

DELETE FROM sod_policies WHERE code = 'SOD_BOM_APPROVAL';
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'bom.%');
DELETE FROM permissions WHERE code LIKE 'bom.%';
