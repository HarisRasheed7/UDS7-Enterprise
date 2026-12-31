-- 0038_init_supply_chain_management.sql
-- Phase 43: Supply Chain Management, Replenishment Optimization, Supplier Scorecards & Supply Risk Governance
-- Enforces FORCE ROW LEVEL SECURITY across 9 tables, PKR NUMERIC(20,4) precision,
-- 6 scm.* permissions, SOD_SCM_RECOMMENDATION_APPROVAL, immutable audit logs,
-- multi-location replenishment policies, explainable simulation runs & recommendations,
-- supplier performance scorecards, supply risk registers, and KPI snapshots.

-- ---------------------------------------------------------------------------
-- 1. Supply Chain Permissions, Role Backfills & Maker-Checker SoD
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('scm.supply_chain.view', 'scm', 'supply_chain', 'view', 'View replenishment policies, simulation runs, recommendations, supplier scorecards, KPIs, and supply risks', FALSE),
  ('scm.policy.manage', 'scm', 'policy', 'manage', 'Create, update, and archive multi-echelon replenishment policies, safety stock, and EOQ parameters', FALSE),
  ('scm.plan.run', 'scm', 'plan', 'run', 'Execute supply-demand balance and replenishment simulations and generate supplier scorecards', FALSE),
  ('scm.recommendation.approve', 'scm', 'recommendation', 'approve', 'Approve, reject, or supersede supply chain replenishment runs and recommendations (SoD maker-checker)', TRUE),
  ('scm.recommendation.execute', 'scm', 'recommendation', 'execute', 'Convert approved replenishment recommendations into formal Purchase Requisitions or Warehouse Transfers', TRUE),
  ('scm.risk.manage', 'scm', 'risk', 'manage', 'Run supply risk scans, register disruption risks, and manage mitigation plans', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'scm.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'scm.supply_chain.view',
  'scm.policy.manage',
  'scm.plan.run',
  'scm.risk.manage'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'scm.supply_chain.view',
  'scm.recommendation.approve',
  'scm.recommendation.execute',
  'scm.risk.manage'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('scm.supply_chain.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT
  o.id,
  'SOD_SCM_RECOMMENDATION_APPROVAL',
  'Replenishment Run Planner Cannot Self-Approve Recommendations',
  'scm.plan.run',
  'scm.recommendation.approve',
  TRUE,
  'BLOCK'
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequence Counters & Replenishment Policies
-- ---------------------------------------------------------------------------

CREATE TABLE scm_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_scm_seq_updated_at
  BEFORE UPDATE ON scm_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE scm_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_seq ON scm_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON scm_sequence_counters TO erp_app_runtime;

CREATE TABLE scm_replenishment_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  policy_code VARCHAR(64) NOT NULL,
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  location_id UUID NOT NULL,
  warehouse_id UUID NULL,
  source_warehouse_id UUID NULL,
  preferred_supplier_id UUID NULL,
  replenishment_method VARCHAR(24) NOT NULL DEFAULT 'REORDER_POINT'
    CHECK (replenishment_method IN ('MIN_MAX', 'REORDER_POINT', 'EOQ', 'FIXED_INTERVAL')),
  min_stock_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (min_stock_qty >= 0),
  max_stock_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (max_stock_qty >= 0),
  reorder_point_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (reorder_point_qty >= 0),
  safety_stock_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (safety_stock_qty >= 0),
  order_multiple_qty NUMERIC(20, 4) NOT NULL DEFAULT 1.0000 CHECK (order_multiple_qty > 0),
  lead_time_days INTEGER NOT NULL DEFAULT 7 CHECK (lead_time_days >= 0 AND lead_time_days <= 3650),
  review_cycle_days INTEGER NOT NULL DEFAULT 14 CHECK (review_cycle_days >= 1 AND review_cycle_days <= 365),
  service_level_pct NUMERIC(6, 2) NOT NULL DEFAULT 95.00 CHECK (service_level_pct > 0 AND service_level_pct <= 99.99),
  annual_demand_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (annual_demand_qty >= 0),
  holding_cost_rate_pct NUMERIC(8, 4) NOT NULL DEFAULT 20.0000 CHECK (holding_cost_rate_pct >= 0),
  ordering_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 500.0000 CHECK (ordering_cost_pkr >= 0),
  unit_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (unit_cost_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, policy_code),
  UNIQUE (organization_id, product_id, location_id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, preferred_supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_scm_policies_updated_at
  BEFORE UPDATE ON scm_replenishment_policies
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE scm_replenishment_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_replenishment_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_policies ON scm_replenishment_policies
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON scm_replenishment_policies TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Replenishment Simulation Runs & Explainable Recommendations
-- ---------------------------------------------------------------------------

CREATE TABLE scm_replenishment_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  run_number VARCHAR(64) NOT NULL,
  run_name VARCHAR(160) NOT NULL,
  horizon_start DATE NOT NULL,
  horizon_end DATE NOT NULL CHECK (horizon_end >= horizon_start),
  include_open_sales_demand BOOLEAN NOT NULL DEFAULT TRUE,
  include_manufacturing_demand BOOLEAN NOT NULL DEFAULT TRUE,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PARTIALLY_EXECUTED', 'EXECUTED', 'SUPERSEDED')),
  total_policies_evaluated INTEGER NOT NULL DEFAULT 0 CHECK (total_policies_evaluated >= 0),
  total_recommendations_count INTEGER NOT NULL DEFAULT 0 CHECK (total_recommendations_count >= 0),
  total_shortfall_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (total_shortfall_qty >= 0),
  estimated_total_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_total_cost_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  notes TEXT NULL,
  rejection_reason TEXT NULL,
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
  UNIQUE (organization_id, run_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_scm_runs_lookup
  ON scm_replenishment_runs (organization_id, status, created_at DESC);

CREATE TRIGGER trg_scm_runs_updated_at
  BEFORE UPDATE ON scm_replenishment_runs
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE scm_replenishment_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_replenishment_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_runs ON scm_replenishment_runs
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON scm_replenishment_runs TO erp_app_runtime;

CREATE TABLE scm_replenishment_recommendations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  run_id UUID NOT NULL,
  policy_id UUID NOT NULL,
  recommendation_number VARCHAR(64) NOT NULL,
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  location_id UUID NOT NULL,
  warehouse_id UUID NULL,
  source_warehouse_id UUID NULL,
  preferred_supplier_id UUID NULL,
  action_type VARCHAR(24) NOT NULL CHECK (action_type IN ('PURCHASE', 'TRANSFER', 'EXPEDITE', 'NO_ACTION')),
  on_hand_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  reserved_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  incoming_po_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  open_demand_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  net_available_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  target_stock_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  recommended_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (recommended_qty >= 0),
  lead_time_days INTEGER NOT NULL DEFAULT 0 CHECK (lead_time_days >= 0),
  suggested_order_date DATE NOT NULL,
  expected_arrival_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  estimated_unit_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_unit_cost_pkr >= 0),
  estimated_total_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_total_cost_pkr >= 0),
  priority VARCHAR(16) NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'CRITICAL')),
  explanation TEXT NOT NULL,
  calculation_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'RECOMMENDED'
    CHECK (status IN ('RECOMMENDED', 'APPROVED', 'REJECTED', 'CONVERTED', 'CANCELLED')),
  converted_entity_type VARCHAR(32) NULL,
  converted_entity_id UUID NULL,
  converted_document_number VARCHAR(64) NULL,
  converted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  converted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, recommendation_number),
  FOREIGN KEY (organization_id, run_id)
    REFERENCES scm_replenishment_runs(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, policy_id)
    REFERENCES scm_replenishment_policies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, preferred_supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_scm_recs_run
  ON scm_replenishment_recommendations (organization_id, run_id, status, priority);

CREATE TRIGGER trg_scm_recs_updated_at
  BEFORE UPDATE ON scm_replenishment_recommendations
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE scm_replenishment_recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_replenishment_recommendations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_recs ON scm_replenishment_recommendations
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON scm_replenishment_recommendations TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Supplier Scorecards, Supply Risks & KPI Snapshots
-- ---------------------------------------------------------------------------

CREATE TABLE scm_supplier_scorecards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  scorecard_number VARCHAR(64) NOT NULL,
  supplier_id UUID NOT NULL,
  evaluation_period VARCHAR(32) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL CHECK (period_end >= period_start),
  total_po_count INTEGER NOT NULL DEFAULT 0 CHECK (total_po_count >= 0),
  total_receipt_count INTEGER NOT NULL DEFAULT 0 CHECK (total_receipt_count >= 0),
  on_time_delivery_rate_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00 CHECK (on_time_delivery_rate_pct >= 0 AND on_time_delivery_rate_pct <= 100),
  quality_pass_rate_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00 CHECK (quality_pass_rate_pct >= 0 AND quality_pass_rate_pct <= 100),
  fill_rate_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00 CHECK (fill_rate_pct >= 0 AND fill_rate_pct <= 100),
  avg_lead_time_days NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (avg_lead_time_days >= 0),
  promised_lead_time_days NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (promised_lead_time_days >= 0),
  lead_time_variance_days NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  total_spend_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (total_spend_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  overall_score_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00 CHECK (overall_score_pct >= 0 AND overall_score_pct <= 100),
  performance_tier VARCHAR(24) NOT NULL DEFAULT 'APPROVED'
    CHECK (performance_tier IN ('STRATEGIC', 'PREFERRED', 'APPROVED', 'WATCHLIST', 'RESTRICTED')),
  metrics_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT NULL,
  evaluated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, scorecard_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_scm_scorecards_lookup
  ON scm_supplier_scorecards (organization_id, supplier_id, period_end DESC);

CREATE TRIGGER trg_scm_scorecards_updated_at
  BEFORE UPDATE ON scm_supplier_scorecards
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE scm_supplier_scorecards ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_supplier_scorecards FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_scorecards ON scm_supplier_scorecards
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON scm_supplier_scorecards TO erp_app_runtime;

CREATE TABLE scm_supply_risks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  risk_number VARCHAR(64) NOT NULL,
  risk_type VARCHAR(32) NOT NULL
    CHECK (risk_type IN ('SINGLE_SOURCE', 'STOCKOUT_IMMINENT', 'LEAD_TIME_SPIKE', 'SUPPLIER_QUALITY_DROP', 'SUPPLIER_CONCENTRATION', 'CAPACITY_CONSTRAINT')),
  severity VARCHAR(16) NOT NULL DEFAULT 'MEDIUM'
    CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  product_id UUID NULL,
  supplier_id UUID NULL,
  location_id UUID NULL,
  recommendation_id UUID NULL,
  title VARCHAR(180) NOT NULL,
  description TEXT NOT NULL,
  mitigation_plan TEXT NULL,
  estimated_exposure_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_exposure_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'MITIGATING', 'MITIGATED', 'ACCEPTED', 'CLOSED')),
  owner_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  identified_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  resolved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  resolved_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, risk_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, recommendation_id)
    REFERENCES scm_replenishment_recommendations(organization_id, id) ON DELETE SET NULL
);

CREATE INDEX idx_scm_risks_lookup
  ON scm_supply_risks (organization_id, status, severity, created_at DESC);

CREATE TRIGGER trg_scm_risks_updated_at
  BEFORE UPDATE ON scm_supply_risks
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE scm_supply_risks ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_supply_risks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_risks ON scm_supply_risks
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON scm_supply_risks TO erp_app_runtime;

CREATE TABLE scm_kpi_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  snapshot_date DATE NOT NULL,
  fill_rate_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00,
  stock_turnover_ratio NUMERIC(10, 4) NOT NULL DEFAULT 0.0000,
  avg_lead_time_days NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  on_time_supplier_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00,
  service_level_pct NUMERIC(6, 2) NOT NULL DEFAULT 95.00,
  active_stockout_risks INTEGER NOT NULL DEFAULT 0,
  total_inventory_value_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  open_po_value_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_scm_kpis_updated_at
  BEFORE UPDATE ON scm_kpi_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE scm_kpi_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_kpi_snapshots FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_kpis ON scm_kpi_snapshots
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON scm_kpi_snapshots TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Append-Only Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE scm_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('POLICY', 'REPLENISHMENT_RUN', 'RECOMMENDATION', 'SUPPLIER_SCORECARD', 'SUPPLY_RISK', 'KPI_SNAPSHOT', 'EXPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_scm_audit_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Supply chain audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_scm_audit_events_immutable
  BEFORE UPDATE OR DELETE ON scm_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_scm_audit_event_immutability();

ALTER TABLE scm_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_audit_events ON scm_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON scm_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE scm_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE scm_idempotency_records (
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

ALTER TABLE scm_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_scm_idempotency ON scm_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON scm_idempotency_records TO erp_app_runtime;
