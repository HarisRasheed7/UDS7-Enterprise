-- 0029_init_budgeting_and_cost_controls.sql
-- Phase 34 Budgeting & Cost Controls (PRD Sec 17 / PHASES.md Phase 34):
-- Seeds 9 finance.budgeting.* permissions, backfills system roles & SoD policy,
-- and creates 9 FORCE ROW LEVEL SECURITY tables covering:
-- Sequence Counters, Control Policies, Budgets, Versions, Allocations,
-- Traceable Consumptions, Forecast Scenarios, Audit Events, and Idempotency.

-- 1. Seed Phase 34 finance.budgeting.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('finance.budgeting.view', 'finance', 'budgeting', 'view', 'View budgets, versions, allocations, variance reports, forecasts, and threshold alerts', FALSE),
  ('finance.budgeting.policy_manage', 'finance', 'budgeting', 'policy_manage', 'Configure explicit WARN/BLOCK budget control policies and warning/block percentage thresholds', TRUE),
  ('finance.budgeting.manage', 'finance', 'budgeting', 'manage', 'Create, edit, clone revisions, and archive or restore draft budgets', FALSE),
  ('finance.budgeting.submit', 'finance', 'budgeting', 'submit', 'Submit budget versions for management review and approval', FALSE),
  ('finance.budgeting.approve', 'finance', 'budgeting', 'approve', 'Approve, return, or reject submitted budget versions (SoD)', TRUE),
  ('finance.budgeting.activate', 'finance', 'budgeting', 'activate', 'Activate and lock approved budget versions for live enforcement', TRUE),
  ('finance.budgeting.consume', 'finance', 'budgeting', 'consume', 'Evaluate budget checks and record traceable commitments, actuals, or releases', TRUE),
  ('finance.budgeting.forecast_manage', 'finance', 'budgeting', 'forecast_manage', 'Create and run forecast scenario projections against budget versions', FALSE),
  ('finance.budgeting.export', 'finance', 'budgeting', 'export', 'Export actual-vs-budget variance and utilization datasets', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'finance.budgeting.view',
  'finance.budgeting.policy_manage',
  'finance.budgeting.manage',
  'finance.budgeting.submit',
  'finance.budgeting.approve',
  'finance.budgeting.activate',
  'finance.budgeting.consume',
  'finance.budgeting.forecast_manage',
  'finance.budgeting.export'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'FINANCE_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('finance.budgeting.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id,
  code,
  name,
  permission_a,
  permission_b,
  enforce_maker_checker,
  enforcement_mode
)
SELECT
  o.id,
  pol.code,
  pol.name,
  pol.perm_a,
  pol.perm_b,
  TRUE,
  'BLOCK'
FROM organizations o
CROSS JOIN (
  VALUES
    ('SOD_BUDGET_VERSION_APPROVAL', 'Budget Submitter Cannot Self-Approve Budget Version', 'finance.budgeting.manage', 'finance.budgeting.approve')
) AS pol(code, name, perm_a, perm_b)
WHERE NOT EXISTS (
  SELECT 1 FROM sod_policies sp
  WHERE sp.organization_id = o.id AND sp.code = pol.code
);

-- ---------------------------------------------------------------------------
-- 2. Budgeting Sequence Counters & Explicit Control Policies
-- ---------------------------------------------------------------------------

CREATE TABLE budget_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_budget_sequence_counters_updated_at
  BEFORE UPDATE ON budget_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE budget_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budget_sequence_counters ON budget_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON budget_sequence_counters TO erp_app_runtime;

CREATE TABLE budget_control_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  policy_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  dimension_type VARCHAR(24) NOT NULL DEFAULT 'ORGANIZATION'
    CHECK (dimension_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH', 'DEPARTMENT', 'COST_CENTER', 'PROJECT', 'ACCOUNT')),
  enforcement_mode VARCHAR(16) NOT NULL
    CHECK (enforcement_mode IN ('NONE', 'WARN', 'BLOCK')),
  warning_threshold_pct NUMERIC(6, 2) NOT NULL DEFAULT 80.00 CHECK (warning_threshold_pct >= 0 AND warning_threshold_pct <= 500),
  block_threshold_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00 CHECK (block_threshold_pct >= 0 AND block_threshold_pct <= 500),
  include_commitments BOOLEAN NOT NULL DEFAULT TRUE,
  default_currency CHAR(3) NOT NULL DEFAULT 'PKR',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, policy_code)
);

CREATE TRIGGER trg_budget_control_policies_updated_at
  BEFORE UPDATE ON budget_control_policies
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE budget_control_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_control_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budget_control_policies ON budget_control_policies
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON budget_control_policies TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Multi-Dimensional Budgets, Versions & Allocations
-- ---------------------------------------------------------------------------

CREATE TABLE budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  department_id UUID NULL,
  cost_center_id UUID NULL,
  fiscal_year_id UUID NULL,
  budget_code VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  budget_type VARCHAR(24) NOT NULL DEFAULT 'ANNUAL'
    CHECK (budget_type IN ('ANNUAL', 'DEPARTMENTAL', 'PROJECT', 'COST_CENTER', 'ACCOUNT', 'OPERATIONAL')),
  scope_type VARCHAR(24) NOT NULL DEFAULT 'ORGANIZATION'
    CHECK (scope_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH', 'DEPARTMENT', 'COST_CENTER', 'PROJECT')),
  project_code VARCHAR(64) NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL CHECK (end_date >= start_date),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  active_version_id UUID NULL,
  control_policy_id UUID NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, budget_code),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cost_center_id)
    REFERENCES expense_cost_centers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, fiscal_year_id)
    REFERENCES fiscal_years(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, control_policy_id)
    REFERENCES budget_control_policies(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_budgets_org_status_dates
  ON budgets (organization_id, status, start_date DESC);

CREATE TRIGGER trg_budgets_updated_at
  BEFORE UPDATE ON budgets
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE budgets FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budgets ON budgets
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON budgets TO erp_app_runtime;

CREATE TABLE budget_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  budget_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  version_label VARCHAR(120) NOT NULL,
  version_kind VARCHAR(24) NOT NULL DEFAULT 'BASELINE'
    CHECK (version_kind IN ('BASELINE', 'REVISION', 'FORECAST')),
  parent_version_id UUID NULL,
  revision_reason TEXT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  total_allocated NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (total_allocated >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'RETURNED', 'REJECTED', 'APPROVED', 'ACTIVE', 'SUPERSEDED', 'ARCHIVED')),
  notes TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NULL,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  rejected_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  rejected_at TIMESTAMPTZ NULL,
  decision_reason TEXT NULL,
  activated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  activated_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (budget_id, version_number),
  FOREIGN KEY (organization_id, budget_id)
    REFERENCES budgets(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, parent_version_id)
    REFERENCES budget_versions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_budget_versions_org_idemp
  ON budget_versions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_budget_versions_budget_status
  ON budget_versions (organization_id, budget_id, status);

CREATE OR REPLACE FUNCTION app.enforce_budget_version_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('APPROVED', 'ACTIVE', 'SUPERSEDED') THEN
      RAISE EXCEPTION 'Approved or active budget version v% cannot be deleted; create a controlled revision or archive.', OLD.version_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('APPROVED', 'ACTIVE', 'SUPERSEDED') THEN
    IF NEW.total_allocated <> OLD.total_allocated
       OR NEW.currency_code <> OLD.currency_code
       OR NEW.version_number <> OLD.version_number
       OR NEW.budget_id <> OLD.budget_id THEN
      RAISE EXCEPTION 'Approved or active budget version v% financial figures are immutable; create a revision.', OLD.version_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_budget_versions_immutable
  BEFORE UPDATE OR DELETE ON budget_versions
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_budget_version_immutability();

CREATE TRIGGER trg_budget_versions_updated_at
  BEFORE UPDATE ON budget_versions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE budget_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budget_versions ON budget_versions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON budget_versions TO erp_app_runtime;

CREATE TABLE budget_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  budget_id UUID NOT NULL,
  version_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  gl_account_id UUID NULL,
  fiscal_period_id UUID NULL,
  department_id UUID NULL,
  cost_center_id UUID NULL,
  project_code VARCHAR(64) NULL,
  period_start_date DATE NOT NULL,
  period_end_date DATE NOT NULL CHECK (period_end_date >= period_start_date),
  allocated_amount NUMERIC(20, 4) NOT NULL CHECK (allocated_amount >= 0),
  notes VARCHAR(400) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (version_id, line_number),
  FOREIGN KEY (organization_id, budget_id)
    REFERENCES budgets(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, version_id)
    REFERENCES budget_versions(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, fiscal_period_id)
    REFERENCES gl_fiscal_periods(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cost_center_id)
    REFERENCES expense_cost_centers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_budget_allocations_version
  ON budget_allocations (organization_id, version_id, line_number);

ALTER TABLE budget_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_allocations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budget_allocations ON budget_allocations
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON budget_allocations TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Traceable Budget Consumptions & Commitments (Append-Only Ledger)
-- ---------------------------------------------------------------------------

CREATE TABLE budget_consumptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  budget_id UUID NOT NULL,
  version_id UUID NOT NULL,
  allocation_id UUID NULL,
  consumption_number VARCHAR(64) NOT NULL,
  event_type VARCHAR(24) NOT NULL
    CHECK (event_type IN ('COMMITMENT', 'ACTUAL', 'RELEASE', 'REVERSAL', 'CHECK_WARN')),
  source_module VARCHAR(48) NOT NULL DEFAULT 'BUDGETING',
  source_document_type VARCHAR(48) NOT NULL DEFAULT 'MANUAL_CHECK',
  source_document_id UUID NULL,
  source_document_number VARCHAR(64) NULL,
  gl_account_id UUID NULL,
  department_id UUID NULL,
  cost_center_id UUID NULL,
  project_code VARCHAR(64) NULL,
  transaction_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  amount NUMERIC(20, 4) NOT NULL CHECK (amount >= 0),
  signed_amount NUMERIC(20, 4) NOT NULL,
  policy_outcome VARCHAR(24) NOT NULL DEFAULT 'ALLOWED'
    CHECK (policy_outcome IN ('ALLOWED', 'WARNED', 'BLOCKED')),
  notes TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, consumption_number),
  FOREIGN KEY (organization_id, budget_id)
    REFERENCES budgets(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, version_id)
    REFERENCES budget_versions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, allocation_id)
    REFERENCES budget_allocations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cost_center_id)
    REFERENCES expense_cost_centers(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_budget_consumptions_org_idemp
  ON budget_consumptions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_budget_consumptions_budget_date
  ON budget_consumptions (organization_id, budget_id, transaction_date DESC);

CREATE OR REPLACE FUNCTION app.enforce_budget_consumption_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Budget consumption ledger entries are append-only; post a RELEASE or REVERSAL entry instead.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_budget_consumptions_immutable
  BEFORE UPDATE OR DELETE ON budget_consumptions
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_budget_consumption_immutability();

ALTER TABLE budget_consumptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_consumptions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budget_consumptions ON budget_consumptions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON budget_consumptions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Forecasts & Scenario Planning (PRD Sec 17)
-- ---------------------------------------------------------------------------

CREATE TABLE budget_forecasts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  budget_id UUID NOT NULL,
  base_version_id UUID NOT NULL,
  forecast_code VARCHAR(64) NOT NULL,
  name VARCHAR(160) NOT NULL,
  scenario_type VARCHAR(24) NOT NULL DEFAULT 'BASELINE'
    CHECK (scenario_type IN ('BASELINE', 'OPTIMISTIC', 'CONSERVATIVE', 'STRESS_TEST', 'CUSTOM')),
  growth_adjustment_pct NUMERIC(8, 2) NOT NULL DEFAULT 0.00,
  cost_adjustment_pct NUMERIC(8, 2) NOT NULL DEFAULT 0.00,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  projected_total NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (projected_total >= 0),
  variance_vs_budget NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, forecast_code),
  FOREIGN KEY (organization_id, budget_id)
    REFERENCES budgets(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, base_version_id)
    REFERENCES budget_versions(organization_id, id) ON DELETE CASCADE
);

CREATE TRIGGER trg_budget_forecasts_updated_at
  BEFORE UPDATE ON budget_forecasts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE budget_forecasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_forecasts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budget_forecasts ON budget_forecasts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON budget_forecasts TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Append-Only Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE budget_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('POLICY', 'BUDGET', 'VERSION', 'CONSUMPTION', 'FORECAST', 'VARIANCE')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_budget_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Budgeting audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_budget_audit_events_immutable
  BEFORE UPDATE OR DELETE ON budget_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_budget_event_immutability();

ALTER TABLE budget_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budget_audit_events ON budget_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON budget_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE budget_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE budget_idempotency_records (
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

ALTER TABLE budget_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_budget_idempotency_records ON budget_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON budget_idempotency_records TO erp_app_runtime;

