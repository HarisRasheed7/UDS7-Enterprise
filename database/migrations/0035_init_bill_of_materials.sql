-- 0035_init_bill_of_materials.sql
-- Phase 40: Bill of Materials (BOM) and Product Structures
-- Enforces FORCE ROW LEVEL SECURITY across 7 tables, PKR NUMERIC(20,4) precision,
-- 5 bom.* permissions, SOD_BOM_APPROVAL, immutable audit logs, effective-dated revisions,
-- multi-level component lines, scrap factors, rounding rules, alternative substitutes,
-- and non-destructive BOM revision traceability onto mfg_production_orders.

-- ---------------------------------------------------------------------------
-- 1. BOM Permissions, Role Backfills & Maker-Checker SoD Policy
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('bom.bom.view', 'bom', 'bom', 'view', 'View BOM headers, revisions, component structures, substitutes, and cost rollups', FALSE),
  ('bom.bom.manage', 'bom', 'bom', 'manage', 'Create and update draft BOM headers, revisions, lines, scrap factors, and substitutes', FALSE),
  ('bom.bom.approve', 'bom', 'bom', 'approve', 'Approve, activate, supersede, or archive BOM revisions (SoD maker-checker)', TRUE),
  ('bom.bom.explode', 'bom', 'bom', 'explode', 'Execute multi-level BOM explosions, cost rollups, and shortage analysis', FALSE),
  ('bom.bom.export', 'bom', 'bom', 'export', 'Export costed BOM structures and multi-level explosion sheets cleanly', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'bom.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'bom.bom.view',
  'bom.bom.manage',
  'bom.bom.explode',
  'bom.bom.export'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'bom.bom.view',
  'bom.bom.approve',
  'bom.bom.explode',
  'bom.bom.export'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('bom.bom.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT
  o.id,
  'SOD_BOM_APPROVAL',
  'BOM Revision Creator Cannot Self-Approve or Activate Revision',
  'bom.bom.manage',
  'bom.bom.approve',
  TRUE,
  'BLOCK'
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequence Counters, BOM Headers & Versioned Revisions
-- ---------------------------------------------------------------------------

CREATE TABLE bom_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_bom_seq_updated_at
  BEFORE UPDATE ON bom_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bom_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE bom_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bom_seq ON bom_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bom_sequence_counters TO erp_app_runtime;

CREATE TABLE bom_headers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  bom_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  bom_type VARCHAR(24) NOT NULL DEFAULT 'STANDARD'
    CHECK (bom_type IN ('STANDARD', 'PHANTOM', 'ENGINEERING', 'KIT')),
  base_quantity NUMERIC(20, 4) NOT NULL DEFAULT 1.0000 CHECK (base_quantity > 0),
  routing_id UUID NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  is_default BOOLEAN NOT NULL DEFAULT TRUE,
  active_revision_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, bom_code),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, routing_id)
    REFERENCES mfg_routings(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_bom_headers_org_prod
  ON bom_headers (organization_id, product_id, status);

CREATE TRIGGER trg_bom_headers_updated_at
  BEFORE UPDATE ON bom_headers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bom_headers ENABLE ROW LEVEL SECURITY;
ALTER TABLE bom_headers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bom_headers ON bom_headers
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bom_headers TO erp_app_runtime;

CREATE TABLE bom_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bom_header_id UUID NOT NULL,
  revision_code VARCHAR(32) NOT NULL,
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  effective_to DATE NULL CHECK (effective_to IS NULL OR effective_to >= effective_from),
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'OBSOLETE')),
  yield_pct NUMERIC(7, 4) NOT NULL DEFAULT 100.0000 CHECK (yield_pct > 0 AND yield_pct <= 100),
  estimated_unit_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_unit_cost >= 0),
  change_notes TEXT NULL,
  rejection_reason TEXT NULL,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  obsoleted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  obsoleted_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, bom_header_id, revision_code),
  UNIQUE (bom_header_id, revision_number),
  FOREIGN KEY (organization_id, bom_header_id)
    REFERENCES bom_headers(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_bom_revisions_org_status
  ON bom_revisions (organization_id, bom_header_id, status, effective_from);

CREATE TRIGGER trg_bom_revisions_updated_at
  BEFORE UPDATE ON bom_revisions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bom_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE bom_revisions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bom_revisions ON bom_revisions
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON bom_revisions TO erp_app_runtime;

ALTER TABLE bom_headers
  ADD CONSTRAINT fk_bom_headers_active_revision
  FOREIGN KEY (organization_id, active_revision_id)
  REFERENCES bom_revisions(organization_id, id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- 3. BOM Component Lines & Alternative Substitutes
-- ---------------------------------------------------------------------------

CREATE TABLE bom_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bom_revision_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  component_product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity > 0),
  scrap_factor_pct NUMERIC(7, 4) NOT NULL DEFAULT 0.0000 CHECK (scrap_factor_pct >= 0 AND scrap_factor_pct <= 500),
  rounding_mode VARCHAR(16) NOT NULL DEFAULT 'ROUND_4'
    CHECK (rounding_mode IN ('NONE', 'ROUND_4', 'HALF_UP', 'CEIL')),
  is_phantom BOOLEAN NOT NULL DEFAULT FALSE,
  operation_seq INTEGER NULL CHECK (operation_seq IS NULL OR operation_seq >= 1),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (bom_revision_id, line_number),
  FOREIGN KEY (organization_id, bom_revision_id)
    REFERENCES bom_revisions(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, component_product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_bom_lines_updated_at
  BEFORE UPDATE ON bom_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE bom_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE bom_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bom_lines ON bom_lines
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON bom_lines TO erp_app_runtime;

CREATE TABLE bom_line_substitutes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bom_line_id UUID NOT NULL,
  substitute_product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  conversion_ratio NUMERIC(18, 6) NOT NULL DEFAULT 1.000000 CHECK (conversion_ratio > 0),
  priority_rank INTEGER NOT NULL DEFAULT 1 CHECK (priority_rank >= 1),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (bom_line_id, substitute_product_id),
  FOREIGN KEY (organization_id, bom_line_id)
    REFERENCES bom_lines(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, substitute_product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE bom_line_substitutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE bom_line_substitutes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bom_substitutes ON bom_line_substitutes
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON bom_line_substitutes TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Traceability Link on Manufacturing Production Orders
-- ---------------------------------------------------------------------------

ALTER TABLE mfg_production_orders
  ADD COLUMN IF NOT EXISTS bom_header_id UUID NULL,
  ADD COLUMN IF NOT EXISTS bom_revision_id UUID NULL,
  ADD COLUMN IF NOT EXISTS bom_revision_snapshot JSONB NULL;

ALTER TABLE mfg_production_orders
  ADD CONSTRAINT fk_mfg_po_bom_header
    FOREIGN KEY (organization_id, bom_header_id)
    REFERENCES bom_headers(organization_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_mfg_po_bom_revision
    FOREIGN KEY (organization_id, bom_revision_id)
    REFERENCES bom_revisions(organization_id, id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- 5. Append-Only Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE bom_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('BOM_HEADER', 'BOM_REVISION', 'EXPLOSION', 'EXPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_bom_audit_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'BOM audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_bom_audit_events_immutable
  BEFORE UPDATE OR DELETE ON bom_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_bom_audit_event_immutability();

ALTER TABLE bom_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE bom_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bom_audit_events ON bom_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON bom_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE bom_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE bom_idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  operation_scope VARCHAR(32) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash VARCHAR(64) NOT NULL,
  response_status INTEGER NOT NULL CHECK (response_status BETWEEN 200 AND 299),
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, operation_scope, idempotency_key)
);

ALTER TABLE bom_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE bom_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_bom_idempotency ON bom_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON bom_idempotency_records TO erp_app_runtime;
