-- 0034_init_manufacturing_mrp.sql
-- Phase 39: Manufacturing and Material Requirements Planning (MRP)
-- Enforces FORCE ROW LEVEL SECURITY across 14 tables, PKR NUMERIC(20,4) precision,
-- 7 mfg.* permissions, SOD_MFG_ORDER_APPROVAL, immutable audit logs,
-- work centers, routings, production orders, material substitutions, reservations,
-- rework tracking, finished-goods/by-product/scrap outputs, GL WIP accounting, and MRP runs.

-- ---------------------------------------------------------------------------
-- 1. Manufacturing Permissions, Role Backfills & Maker-Checker SoD Policy
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('mfg.manufacturing.view', 'manufacturing', 'orders', 'view', 'View work centers, routings, manufacturing orders, shortages, and MRP suggestions', FALSE),
  ('mfg.config.manage', 'manufacturing', 'config', 'manage', 'Configure manufacturing GL control accounts, work centers, and product routings', TRUE),
  ('mfg.order.manage', 'manufacturing', 'orders', 'manage', 'Create, update, substitute materials, submit, and return materials on production orders', FALSE),
  ('mfg.order.approve', 'manufacturing', 'orders', 'approve', 'Approve, release with stock reservations, and cancel released manufacturing orders (SoD)', TRUE),
  ('mfg.execution.post', 'manufacturing', 'execution', 'post', 'Issue materials to WIP, complete operations, record rework, and post finished goods/scrap to GL', TRUE),
  ('mfg.mrp.run', 'manufacturing', 'mrp', 'run', 'Execute Material Requirements Planning (MRP) runs and evaluate demand/supply shortages', FALSE),
  ('mfg.mrp.convert', 'manufacturing', 'mrp', 'convert', 'Convert open MRP suggestions into formal purchase requisitions or draft production orders', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'mfg.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'mfg.manufacturing.view',
  'mfg.config.manage',
  'mfg.order.manage',
  'mfg.execution.post',
  'mfg.mrp.run'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'mfg.manufacturing.view',
  'mfg.config.manage',
  'mfg.order.approve',
  'mfg.mrp.run',
  'mfg.mrp.convert'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('mfg.manufacturing.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT
  o.id,
  'SOD_MFG_ORDER_APPROVAL',
  'Manufacturing Order Creator Cannot Self-Approve Order Release',
  'mfg.order.manage',
  'mfg.order.approve',
  TRUE,
  'BLOCK'
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequences & Manufacturing Control Settings
-- ---------------------------------------------------------------------------

CREATE TABLE mfg_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_mfg_seq_updated_at
  BEFORE UPDATE ON mfg_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_seq ON mfg_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON mfg_sequence_counters TO erp_app_runtime;

CREATE TABLE mfg_control_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  default_currency CHAR(3) NOT NULL DEFAULT 'PKR',
  raw_material_account_id UUID NOT NULL,
  wip_account_id UUID NOT NULL,
  finished_goods_account_id UUID NOT NULL,
  overhead_absorption_account_id UUID NULL,
  scrap_variance_account_id UUID NULL,
  require_approval_before_release BOOLEAN NOT NULL DEFAULT TRUE,
  auto_reserve_on_release BOOLEAN NOT NULL DEFAULT TRUE,
  auto_post_gl BOOLEAN NOT NULL DEFAULT TRUE,
  default_planning_horizon_days INTEGER NOT NULL DEFAULT 30 CHECK (default_planning_horizon_days BETWEEN 1 AND 365),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id),
  FOREIGN KEY (organization_id, raw_material_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, wip_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, finished_goods_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, overhead_absorption_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, scrap_variance_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_mfg_ctrl_updated_at
  BEFORE UPDATE ON mfg_control_settings
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_control_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_control_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_ctrl ON mfg_control_settings
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON mfg_control_settings TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Work Centers & Routings
-- ---------------------------------------------------------------------------

CREATE TABLE mfg_work_centers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  department_id UUID NULL,
  warehouse_id UUID NULL,
  location_id UUID NULL,
  work_center_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  work_center_type VARCHAR(32) NOT NULL DEFAULT 'ASSEMBLY'
    CHECK (work_center_type IN ('ASSEMBLY', 'MACHINING', 'PACKAGING', 'FINISHING', 'QUALITY_LAB', 'SUBCONTRACTING')),
  capacity_units NUMERIC(12, 4) NOT NULL DEFAULT 1.0000 CHECK (capacity_units > 0),
  shift_hours_per_day NUMERIC(6, 2) NOT NULL DEFAULT 8.00 CHECK (shift_hours_per_day > 0 AND shift_hours_per_day <= 24),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  hourly_rate NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (hourly_rate >= 0),
  setup_minutes_default INTEGER NOT NULL DEFAULT 0 CHECK (setup_minutes_default >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'MAINTENANCE', 'INACTIVE')),
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, work_center_code),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_mfg_wc_updated_at
  BEFORE UPDATE ON mfg_work_centers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_work_centers ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_work_centers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_wc ON mfg_work_centers
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON mfg_work_centers TO erp_app_runtime;

CREATE TABLE mfg_routings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  routing_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  revision_tag VARCHAR(24) NOT NULL DEFAULT 'R1',
  is_default BOOLEAN NOT NULL DEFAULT TRUE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DRAFT', 'OBSOLETE')),
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, routing_code),
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_mfg_routings_updated_at
  BEFORE UPDATE ON mfg_routings
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_routings ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_routings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_routings ON mfg_routings
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON mfg_routings TO erp_app_runtime;

CREATE TABLE mfg_routing_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  routing_id UUID NOT NULL,
  operation_seq INTEGER NOT NULL CHECK (operation_seq >= 1),
  operation_name VARCHAR(160) NOT NULL,
  work_center_id UUID NOT NULL,
  setup_minutes INTEGER NOT NULL DEFAULT 0 CHECK (setup_minutes >= 0),
  run_minutes_per_unit NUMERIC(12, 4) NOT NULL DEFAULT 1.0000 CHECK (run_minutes_per_unit >= 0),
  scrap_allowance_pct NUMERIC(7, 4) NOT NULL DEFAULT 0.0000 CHECK (scrap_allowance_pct >= 0 AND scrap_allowance_pct <= 100),
  instructions TEXT NULL,
  UNIQUE (organization_id, id),
  UNIQUE (routing_id, operation_seq),
  FOREIGN KEY (organization_id, routing_id)
    REFERENCES mfg_routings(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, work_center_id)
    REFERENCES mfg_work_centers(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE mfg_routing_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_routing_operations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_routing_ops ON mfg_routing_operations
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON mfg_routing_operations TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Production Orders, Material Demand/Substitution, Operations, Outputs & Rework
-- ---------------------------------------------------------------------------

CREATE TABLE mfg_production_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  mo_number VARCHAR(64) NOT NULL,
  product_id UUID NOT NULL,
  routing_id UUID NULL,
  source_warehouse_id UUID NULL,
  source_location_id UUID NOT NULL,
  destination_warehouse_id UUID NULL,
  destination_location_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  planned_qty NUMERIC(20, 4) NOT NULL CHECK (planned_qty > 0),
  completed_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (completed_qty >= 0),
  scrap_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (scrap_qty >= 0),
  priority VARCHAR(16) NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  planned_start_date DATE NULL,
  planned_end_date DATE NULL,
  actual_start_at TIMESTAMPTZ NULL,
  actual_completed_at TIMESTAMPTZ NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CLOSED', 'CANCELLED')),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  estimated_material_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_material_cost >= 0),
  actual_material_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (actual_material_cost >= 0),
  actual_overhead_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (actual_overhead_cost >= 0),
  total_wip_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (total_wip_cost >= 0),
  scrap_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (scrap_cost >= 0),
  gl_issue_journal_id UUID NULL,
  gl_completion_journal_id UUID NULL,
  mrp_suggestion_id UUID NULL,
  notes TEXT NULL,
  rejection_reason TEXT NULL,
  cancellation_reason TEXT NULL,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  released_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  released_at TIMESTAMPTZ NULL,
  closed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, mo_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, routing_id)
    REFERENCES mfg_routings(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_issue_journal_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_completion_journal_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_mfg_po_org_status
  ON mfg_production_orders (organization_id, status, planned_end_date, created_at DESC);

CREATE TRIGGER trg_mfg_po_updated_at
  BEFORE UPDATE ON mfg_production_orders
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_production_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_production_orders FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_po ON mfg_production_orders
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON mfg_production_orders TO erp_app_runtime;

CREATE TABLE mfg_order_material_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  production_order_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  component_product_id UUID NOT NULL,
  substitution_product_id UUID NULL,
  substitution_reason TEXT NULL,
  uom_id UUID NOT NULL,
  planned_qty NUMERIC(20, 4) NOT NULL CHECK (planned_qty > 0),
  reserved_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (reserved_qty >= 0),
  issued_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (issued_qty >= 0),
  consumed_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (consumed_qty >= 0),
  scrap_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (scrap_qty >= 0),
  returned_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (returned_qty >= 0),
  shortage_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (shortage_qty >= 0),
  unit_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (unit_cost >= 0),
  total_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (total_cost >= 0),
  inventory_reservation_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED', 'RESERVED', 'SHORTAGE', 'PARTIALLY_ISSUED', 'ISSUED', 'RETURNED')),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (production_order_id, line_number),
  FOREIGN KEY (organization_id, production_order_id)
    REFERENCES mfg_production_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, component_product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, substitution_product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_reservation_id)
    REFERENCES inventory_stock_reservations(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_mfg_mat_lines_updated_at
  BEFORE UPDATE ON mfg_order_material_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_order_material_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_order_material_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_mat_lines ON mfg_order_material_lines
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON mfg_order_material_lines TO erp_app_runtime;

CREATE TABLE mfg_order_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  production_order_id UUID NOT NULL,
  operation_seq INTEGER NOT NULL CHECK (operation_seq >= 1),
  operation_name VARCHAR(160) NOT NULL,
  work_center_id UUID NOT NULL,
  planned_setup_minutes INTEGER NOT NULL DEFAULT 0 CHECK (planned_setup_minutes >= 0),
  planned_run_minutes NUMERIC(12, 4) NOT NULL DEFAULT 0.0000 CHECK (planned_run_minutes >= 0),
  actual_minutes NUMERIC(12, 4) NOT NULL DEFAULT 0.0000 CHECK (actual_minutes >= 0),
  processed_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (processed_qty >= 0),
  scrap_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (scrap_qty >= 0),
  hourly_rate NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (hourly_rate >= 0),
  absorbed_overhead_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (absorbed_overhead_cost >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'REWORK_REQUIRED')),
  completed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  completed_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (production_order_id, operation_seq),
  FOREIGN KEY (organization_id, production_order_id)
    REFERENCES mfg_production_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, work_center_id)
    REFERENCES mfg_work_centers(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_mfg_order_ops_updated_at
  BEFORE UPDATE ON mfg_order_operations
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_order_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_order_operations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_order_ops ON mfg_order_operations
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON mfg_order_operations TO erp_app_runtime;

CREATE TABLE mfg_order_outputs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  production_order_id UUID NOT NULL,
  output_number VARCHAR(64) NOT NULL,
  output_type VARCHAR(24) NOT NULL DEFAULT 'FINISHED_GOOD'
    CHECK (output_type IN ('FINISHED_GOOD', 'BY_PRODUCT', 'SCRAP')),
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  destination_location_id UUID NOT NULL,
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity > 0),
  wastage_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (wastage_qty >= 0),
  unit_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (unit_cost >= 0),
  total_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (total_cost >= 0),
  inventory_transaction_id UUID NULL,
  notes TEXT NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, output_number),
  FOREIGN KEY (organization_id, production_order_id)
    REFERENCES mfg_production_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, inventory_transaction_id)
    REFERENCES inventory_transactions(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE mfg_order_outputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_order_outputs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_outputs ON mfg_order_outputs
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON mfg_order_outputs TO erp_app_runtime;

CREATE TABLE mfg_order_rework_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  production_order_id UUID NOT NULL,
  operation_id UUID NULL,
  rework_number VARCHAR(64) NOT NULL,
  rework_qty NUMERIC(20, 4) NOT NULL CHECK (rework_qty > 0),
  added_overhead_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (added_overhead_cost >= 0),
  reason TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  requested_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  completed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, rework_number),
  FOREIGN KEY (organization_id, production_order_id)
    REFERENCES mfg_production_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, operation_id)
    REFERENCES mfg_order_operations(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_mfg_rework_updated_at
  BEFORE UPDATE ON mfg_order_rework_requests
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_order_rework_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_order_rework_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_rework ON mfg_order_rework_requests
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON mfg_order_rework_requests TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. MRP Planning Runs & Controlled Purchase / Production Suggestions
-- ---------------------------------------------------------------------------

CREATE TABLE mfg_mrp_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  run_number VARCHAR(64) NOT NULL,
  planning_horizon_days INTEGER NOT NULL DEFAULT 30 CHECK (planning_horizon_days BETWEEN 1 AND 365),
  horizon_end_date DATE NOT NULL,
  include_sales_orders BOOLEAN NOT NULL DEFAULT TRUE,
  include_safety_stock BOOLEAN NOT NULL DEFAULT TRUE,
  total_items_evaluated INTEGER NOT NULL DEFAULT 0 CHECK (total_items_evaluated >= 0),
  total_shortage_items INTEGER NOT NULL DEFAULT 0 CHECK (total_shortage_items >= 0),
  total_suggestions INTEGER NOT NULL DEFAULT 0 CHECK (total_suggestions >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'FAILED')),
  notes TEXT NULL,
  run_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, run_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE mfg_mrp_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_mrp_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_mrp_runs ON mfg_mrp_runs
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON mfg_mrp_runs TO erp_app_runtime;

CREATE TABLE mfg_mrp_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  mrp_run_id UUID NOT NULL,
  suggestion_number VARCHAR(64) NOT NULL,
  suggestion_type VARCHAR(28) NOT NULL
    CHECK (suggestion_type IN ('PURCHASE_SUGGESTION', 'PRODUCTION_SUGGESTION', 'SHORTAGE_ALERT')),
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  location_id UUID NULL,
  required_date DATE NOT NULL,
  suggested_order_date DATE NOT NULL,
  lead_time_days INTEGER NOT NULL DEFAULT 7 CHECK (lead_time_days >= 0),
  gross_requirement_qty NUMERIC(20, 4) NOT NULL CHECK (gross_requirement_qty >= 0),
  on_hand_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  reserved_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (reserved_qty >= 0),
  incoming_supply_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (incoming_supply_qty >= 0),
  safety_stock_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (safety_stock_qty >= 0),
  net_requirement_qty NUMERIC(20, 4) NOT NULL CHECK (net_requirement_qty > 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  estimated_unit_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_unit_cost >= 0),
  estimated_total_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_total_cost >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CONVERTED', 'DISMISSED')),
  converted_entity_type VARCHAR(32) NULL,
  converted_entity_id UUID NULL,
  converted_document_number VARCHAR(64) NULL,
  converted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  converted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, suggestion_number),
  FOREIGN KEY (organization_id, mrp_run_id)
    REFERENCES mfg_mrp_runs(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_mfg_mrp_suggestions_updated_at
  BEFORE UPDATE ON mfg_mrp_suggestions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE mfg_mrp_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_mrp_suggestions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_mrp_suggestions ON mfg_mrp_suggestions
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON mfg_mrp_suggestions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Append-Only Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE mfg_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('CONTROL', 'WORK_CENTER', 'ROUTING', 'PRODUCTION_ORDER', 'MRP_RUN', 'MRP_SUGGESTION', 'REWORK')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_mfg_audit_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Manufacturing audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_mfg_audit_events_immutable
  BEFORE UPDATE OR DELETE ON mfg_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_mfg_audit_event_immutability();

ALTER TABLE mfg_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_audit_events ON mfg_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON mfg_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE mfg_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE mfg_idempotency_records (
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

ALTER TABLE mfg_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfg_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mfg_idempotency ON mfg_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON mfg_idempotency_records TO erp_app_runtime;
