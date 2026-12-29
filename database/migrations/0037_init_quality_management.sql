-- 0037_init_quality_management.sql
-- Phase 42: Quality Management, Inspection Plans, Checkpoints, Quality Holds, NCR & CAPA
-- Enforces FORCE ROW LEVEL SECURITY across 10 tables, PKR NUMERIC(20,4) precision,
-- 6 quality.* permissions, SOD_QUALITY_DISPOSITION_APPROVAL, immutable audit logs,
-- inspection plans & tolerances, inspection results & COA disposition, operational holds,
-- nonconformance reports (NCR), and corrective/preventive actions (CAPA).

-- ---------------------------------------------------------------------------
-- 1. Quality Permissions, Role Backfills & Maker-Checker SoD
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('quality.quality.view', 'quality', 'quality', 'view', 'View inspection plans, quality inspections, holds, NCRs, CAPAs, certificates, and audit history', FALSE),
  ('quality.plan.manage', 'quality', 'plan', 'manage', 'Create, update, activate, and archive quality inspection plans and tolerance checkpoints', FALSE),
  ('quality.inspection.execute', 'quality', 'inspection', 'execute', 'Create quality inspections, record checkpoint measurements, and submit results for disposition review', FALSE),
  ('quality.disposition.approve', 'quality', 'disposition', 'approve', 'Approve final inspection dispositions (Accept/Reject/Quarantine/Rework/Scrap) and release Certificate of Analysis (SoD maker-checker)', TRUE),
  ('quality.ncr_capa.manage', 'quality', 'ncr_capa', 'manage', 'Create and manage nonconformance reports (NCR), root-cause investigations, and corrective/preventive actions (CAPA)', FALSE),
  ('quality.hold.override', 'quality', 'hold', 'override', 'Release or override active quality holds and restricted quarantine blocks with audited justification', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'quality.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'quality.quality.view',
  'quality.plan.manage',
  'quality.inspection.execute',
  'quality.ncr_capa.manage'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'quality.quality.view',
  'quality.disposition.approve',
  'quality.ncr_capa.manage',
  'quality.hold.override'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('quality.quality.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT
  o.id,
  'SOD_QUALITY_DISPOSITION_APPROVAL',
  'Quality Inspector Cannot Self-Approve Final Inspection Disposition',
  'quality.inspection.execute',
  'quality.disposition.approve',
  TRUE,
  'BLOCK'
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequences, Inspection Plans & Checkpoints
-- ---------------------------------------------------------------------------

CREATE TABLE qm_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_qm_seq_updated_at
  BEFORE UPDATE ON qm_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE qm_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_seq ON qm_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON qm_sequence_counters TO erp_app_runtime;

CREATE TABLE qm_inspection_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  plan_code VARCHAR(64) NOT NULL,
  plan_name VARCHAR(160) NOT NULL,
  inspection_stage VARCHAR(24) NOT NULL
    CHECK (inspection_stage IN ('INCOMING', 'IN_PROCESS', 'FINAL', 'RETURN_REVIEW')),
  product_id UUID NULL,
  product_category_id UUID NULL,
  sampling_type VARCHAR(24) NOT NULL DEFAULT 'FIXED_QTY'
    CHECK (sampling_type IN ('FIXED_QTY', 'PERCENTAGE', 'FULL_100')),
  sample_size_value NUMERIC(20, 4) NOT NULL DEFAULT 1.0000 CHECK (sample_size_value > 0),
  aql_percent NUMERIC(8, 4) NOT NULL DEFAULT 0.0000 CHECK (aql_percent >= 0 AND aql_percent <= 100),
  auto_hold_on_fail BOOLEAN NOT NULL DEFAULT TRUE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, plan_code),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_category_id)
    REFERENCES product_categories(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_qm_plans_updated_at
  BEFORE UPDATE ON qm_inspection_plans
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE qm_inspection_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_inspection_plans FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_plans ON qm_inspection_plans
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON qm_inspection_plans TO erp_app_runtime;

CREATE TABLE qm_inspection_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  plan_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no >= 1),
  checkpoint_code VARCHAR(64) NOT NULL,
  checkpoint_name VARCHAR(160) NOT NULL,
  check_type VARCHAR(24) NOT NULL
    CHECK (check_type IN ('NUMERIC_RANGE', 'BOOLEAN_PASS_FAIL', 'VISUAL_GRADE')),
  uom_id UUID NULL,
  target_value NUMERIC(20, 4) NULL,
  min_value NUMERIC(20, 4) NULL,
  max_value NUMERIC(20, 4) NULL,
  expected_boolean BOOLEAN NULL,
  acceptable_grades JSONB NOT NULL DEFAULT '["A","B"]'::jsonb,
  is_critical BOOLEAN NOT NULL DEFAULT FALSE,
  instructions TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, plan_id, line_no),
  UNIQUE (organization_id, plan_id, checkpoint_code),
  FOREIGN KEY (organization_id, plan_id)
    REFERENCES qm_inspection_plans(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_qm_checkpoints_updated_at
  BEFORE UPDATE ON qm_inspection_checkpoints
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE qm_inspection_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_inspection_checkpoints FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_checkpoints ON qm_inspection_checkpoints
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON qm_inspection_checkpoints TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Quality Inspections, Checkpoint Results & Quality Holds
-- ---------------------------------------------------------------------------

CREATE TABLE qm_quality_inspections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  inspection_number VARCHAR(64) NOT NULL,
  plan_id UUID NULL,
  inspection_stage VARCHAR(24) NOT NULL
    CHECK (inspection_stage IN ('INCOMING', 'IN_PROCESS', 'FINAL', 'RETURN_REVIEW')),
  source_type VARCHAR(32) NOT NULL
    CHECK (source_type IN ('PURCHASE_RECEIPT', 'PRODUCTION_ORDER', 'INVENTORY_LOT', 'SALES_RETURN', 'MANUAL')),
  source_reference VARCHAR(120) NULL,
  source_id UUID NULL,
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  location_id UUID NOT NULL,
  warehouse_id UUID NULL,
  lot_id UUID NULL,
  batch_number VARCHAR(120) NULL,
  inspected_qty NUMERIC(20, 4) NOT NULL CHECK (inspected_qty > 0),
  sample_qty NUMERIC(20, 4) NOT NULL CHECK (sample_qty > 0),
  passed_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (passed_qty >= 0),
  failed_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (failed_qty >= 0),
  status VARCHAR(32) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'IN_PROGRESS', 'PENDING_APPROVAL', 'PASSED', 'FAILED', 'CONDITIONALLY_APPROVED', 'CANCELLED')),
  disposition VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (disposition IN ('PENDING', 'ACCEPT', 'REJECT', 'QUARANTINE', 'REWORK', 'SCRAP')),
  certificate_number VARCHAR(64) NULL,
  inspector_notes TEXT NULL,
  disposition_notes TEXT NULL,
  rejection_reason TEXT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, inspection_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, plan_id)
    REFERENCES qm_inspection_plans(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lot_id)
    REFERENCES warehouse_lots(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_qm_inspections_lookup
  ON qm_quality_inspections (organization_id, status, inspection_stage, created_at DESC);

CREATE TRIGGER trg_qm_inspections_updated_at
  BEFORE UPDATE ON qm_quality_inspections
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE qm_quality_inspections ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_quality_inspections FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_inspections ON qm_quality_inspections
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON qm_quality_inspections TO erp_app_runtime;

CREATE TABLE qm_inspection_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  inspection_id UUID NOT NULL,
  checkpoint_id UUID NULL,
  line_no INTEGER NOT NULL CHECK (line_no >= 1),
  checkpoint_code VARCHAR(64) NOT NULL,
  checkpoint_name VARCHAR(160) NOT NULL,
  check_type VARCHAR(24) NOT NULL
    CHECK (check_type IN ('NUMERIC_RANGE', 'BOOLEAN_PASS_FAIL', 'VISUAL_GRADE')),
  is_critical BOOLEAN NOT NULL DEFAULT FALSE,
  measured_value NUMERIC(20, 4) NULL,
  measured_boolean BOOLEAN NULL,
  measured_grade VARCHAR(32) NULL,
  sample_unit_no INTEGER NOT NULL DEFAULT 1 CHECK (sample_unit_no >= 1),
  defect_count INTEGER NOT NULL DEFAULT 0 CHECK (defect_count >= 0),
  defect_code VARCHAR(48) NULL,
  is_passed BOOLEAN NOT NULL,
  evaluation_note TEXT NULL,
  recorded_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, inspection_id, line_no),
  FOREIGN KEY (organization_id, inspection_id)
    REFERENCES qm_quality_inspections(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, checkpoint_id)
    REFERENCES qm_inspection_checkpoints(organization_id, id) ON DELETE SET NULL
);

CREATE TRIGGER trg_qm_results_updated_at
  BEFORE UPDATE ON qm_inspection_results
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE qm_inspection_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_inspection_results FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_results ON qm_inspection_results
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON qm_inspection_results TO erp_app_runtime;

CREATE TABLE qm_quality_holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  hold_number VARCHAR(64) NOT NULL,
  inspection_id UUID NULL,
  product_id UUID NOT NULL,
  location_id UUID NOT NULL,
  warehouse_id UUID NULL,
  lot_id UUID NULL,
  batch_number VARCHAR(120) NULL,
  held_qty NUMERIC(20, 4) NOT NULL CHECK (held_qty > 0),
  hold_type VARCHAR(24) NOT NULL DEFAULT 'QUALITY_HOLD'
    CHECK (hold_type IN ('QUALITY_HOLD', 'QUARANTINE', 'REWORK_HOLD', 'SCRAP_HOLD')),
  reason TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'RELEASED', 'OVERRIDDEN', 'SCRAPPED')),
  override_reason TEXT NULL,
  release_notes TEXT NULL,
  placed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  resolved_at TIMESTAMPTZ NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, hold_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inspection_id)
    REFERENCES qm_quality_inspections(organization_id, id) ON DELETE SET NULL,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lot_id)
    REFERENCES warehouse_lots(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_qm_holds_active_lookup
  ON qm_quality_holds (organization_id, status, product_id, location_id);

CREATE TRIGGER trg_qm_holds_updated_at
  BEFORE UPDATE ON qm_quality_holds
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE qm_quality_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_quality_holds FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_holds ON qm_quality_holds
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON qm_quality_holds TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Nonconformance Reports (NCR) & Corrective/Preventive Actions (CAPA)
-- ---------------------------------------------------------------------------

CREATE TABLE qm_nonconformance_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  ncr_number VARCHAR(64) NOT NULL,
  inspection_id UUID NULL,
  hold_id UUID NULL,
  product_id UUID NOT NULL,
  location_id UUID NULL,
  lot_id UUID NULL,
  batch_number VARCHAR(120) NULL,
  defect_category VARCHAR(32) NOT NULL DEFAULT 'FUNCTIONAL'
    CHECK (defect_category IN ('DIMENSIONAL', 'VISUAL', 'FUNCTIONAL', 'PACKAGING', 'CONTAMINATION', 'DOCUMENTATION', 'OTHER')),
  severity VARCHAR(16) NOT NULL DEFAULT 'MAJOR'
    CHECK (severity IN ('MINOR', 'MAJOR', 'CRITICAL')),
  affected_qty NUMERIC(20, 4) NOT NULL CHECK (affected_qty > 0),
  estimated_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_cost_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  problem_statement TEXT NOT NULL,
  root_cause TEXT NULL,
  containment_action TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'UNDER_INVESTIGATION', 'CAPA_REQUIRED', 'CLOSED', 'CANCELLED')),
  requires_capa BOOLEAN NOT NULL DEFAULT TRUE,
  reported_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  investigated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, ncr_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inspection_id)
    REFERENCES qm_quality_inspections(organization_id, id) ON DELETE SET NULL,
  FOREIGN KEY (organization_id, hold_id)
    REFERENCES qm_quality_holds(organization_id, id) ON DELETE SET NULL,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lot_id)
    REFERENCES warehouse_lots(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_qm_ncr_lookup
  ON qm_nonconformance_reports (organization_id, status, severity, created_at DESC);

CREATE TRIGGER trg_qm_ncr_updated_at
  BEFORE UPDATE ON qm_nonconformance_reports
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE qm_nonconformance_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_nonconformance_reports FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_ncr ON qm_nonconformance_reports
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON qm_nonconformance_reports TO erp_app_runtime;

CREATE TABLE qm_corrective_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  ncr_id UUID NOT NULL,
  capa_number VARCHAR(64) NOT NULL,
  action_type VARCHAR(16) NOT NULL DEFAULT 'CORRECTIVE'
    CHECK (action_type IN ('CORRECTIVE', 'PREVENTIVE')),
  title VARCHAR(180) NOT NULL,
  action_plan TEXT NOT NULL,
  owner_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  due_date DATE NOT NULL,
  effectiveness_criteria TEXT NULL,
  verification_notes TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'IN_PROGRESS', 'VERIFIED', 'CLOSED', 'CANCELLED')),
  verified_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  verified_at TIMESTAMPTZ NULL,
  closed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, capa_number),
  FOREIGN KEY (organization_id, ncr_id)
    REFERENCES qm_nonconformance_reports(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_qm_capa_lookup
  ON qm_corrective_actions (organization_id, ncr_id, status, due_date);

CREATE TRIGGER trg_qm_capa_updated_at
  BEFORE UPDATE ON qm_corrective_actions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE qm_corrective_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_corrective_actions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_capa ON qm_corrective_actions
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON qm_corrective_actions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Append-Only Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE qm_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('INSPECTION_PLAN', 'INSPECTION', 'QUALITY_HOLD', 'NCR', 'CAPA', 'COA', 'EXPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_qm_audit_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Quality management audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_qm_audit_events_immutable
  BEFORE UPDATE OR DELETE ON qm_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_qm_audit_event_immutability();

ALTER TABLE qm_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_audit_events ON qm_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON qm_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE qm_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE qm_idempotency_records (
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

ALTER TABLE qm_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE qm_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_qm_idempotency ON qm_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON qm_idempotency_records TO erp_app_runtime;
