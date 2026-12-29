-- 0036_init_production_planning.sql
-- Phase 41: Production Planning and Scheduling
-- Enforces FORCE ROW LEVEL SECURITY across 9 tables, PKR NUMERIC(20,4) precision,
-- 5 planning.* permissions, SOD_PLANNING_SCHEDULE_APPROVAL, immutable audit logs,
-- demand plans, finite capacity calendars, production schedules, planned orders,
-- capacity allocations, bottleneck/shortage exceptions, and controlled MO release links.

-- ---------------------------------------------------------------------------
-- 1. Production Planning Permissions, Role Backfills & Maker-Checker SoD
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('planning.schedule.view', 'planning', 'schedule', 'view', 'View demand plans, work-center capacity calendars, production schedules, bottlenecks, and exceptions', FALSE),
  ('planning.schedule.manage', 'planning', 'schedule', 'manage', 'Manage demand inputs, capacity calendars, schedule runs, rescheduling, and re-planning suggestions', FALSE),
  ('planning.schedule.approve', 'planning', 'schedule', 'approve', 'Approve or supersede production schedule baselines (SoD maker-checker)', TRUE),
  ('planning.schedule.release', 'planning', 'schedule', 'release', 'Release approved planned orders into formal Manufacturing Orders cleanly', TRUE),
  ('planning.schedule.export', 'planning', 'schedule', 'export', 'Export capacity utilization and finite production schedules cleanly', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'planning.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'planning.schedule.view',
  'planning.schedule.manage',
  'planning.schedule.export'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'planning.schedule.view',
  'planning.schedule.approve',
  'planning.schedule.release',
  'planning.schedule.export'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('planning.schedule.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT
  o.id,
  'SOD_PLANNING_SCHEDULE_APPROVAL',
  'Production Schedule Creator Cannot Self-Approve Schedule Baseline',
  'planning.schedule.manage',
  'planning.schedule.approve',
  TRUE,
  'BLOCK'
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequences, Capacity Calendars & Demand Plans
-- ---------------------------------------------------------------------------

CREATE TABLE pp_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_pp_seq_updated_at
  BEFORE UPDATE ON pp_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pp_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_seq ON pp_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pp_sequence_counters TO erp_app_runtime;

CREATE TABLE pp_capacity_calendars (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  work_center_id UUID NOT NULL,
  calendar_date DATE NULL,
  day_of_week SMALLINT NULL CHECK (day_of_week IS NULL OR day_of_week BETWEEN 0 AND 6),
  shift_hours NUMERIC(6, 2) NOT NULL DEFAULT 8.00 CHECK (shift_hours >= 0 AND shift_hours <= 24),
  efficiency_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00 CHECK (efficiency_pct > 0 AND efficiency_pct <= 200),
  maintenance_downtime_minutes INTEGER NOT NULL DEFAULT 0 CHECK (maintenance_downtime_minutes >= 0),
  is_working_day BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, work_center_id)
    REFERENCES mfg_work_centers(organization_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_pp_cal_date_unique
  ON pp_capacity_calendars (organization_id, work_center_id, calendar_date)
  WHERE calendar_date IS NOT NULL;

CREATE UNIQUE INDEX idx_pp_cal_dow_unique
  ON pp_capacity_calendars (organization_id, work_center_id, day_of_week)
  WHERE calendar_date IS NULL AND day_of_week IS NOT NULL;

CREATE TRIGGER trg_pp_cal_updated_at
  BEFORE UPDATE ON pp_capacity_calendars
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pp_capacity_calendars ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_capacity_calendars FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_cal ON pp_capacity_calendars
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON pp_capacity_calendars TO erp_app_runtime;

CREATE TABLE pp_demand_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  demand_number VARCHAR(64) NOT NULL,
  demand_source VARCHAR(24) NOT NULL DEFAULT 'MANUAL_FORECAST'
    CHECK (demand_source IN ('MANUAL_FORECAST', 'SALES_ORDER', 'SAFETY_STOCK')),
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  location_id UUID NOT NULL,
  routing_id UUID NULL,
  bom_revision_id UUID NULL,
  required_qty NUMERIC(20, 4) NOT NULL CHECK (required_qty > 0),
  required_date DATE NOT NULL,
  priority VARCHAR(16) NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT', 'ACTIVE', 'CONSUMED', 'CANCELLED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, demand_number),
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
  FOREIGN KEY (organization_id, routing_id)
    REFERENCES mfg_routings(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bom_revision_id)
    REFERENCES bom_revisions(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_pp_demand_updated_at
  BEFORE UPDATE ON pp_demand_plans
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pp_demand_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_demand_plans FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_demand ON pp_demand_plans
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pp_demand_plans TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Production Schedules, Planned Orders, Capacity Allocations & Exceptions
-- ---------------------------------------------------------------------------

CREATE TABLE pp_production_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  schedule_number VARCHAR(64) NOT NULL,
  name VARCHAR(160) NOT NULL,
  horizon_start DATE NOT NULL,
  horizon_end DATE NOT NULL CHECK (horizon_end >= horizon_start),
  scheduling_mode VARCHAR(24) NOT NULL DEFAULT 'FINITE_CAPACITY'
    CHECK (scheduling_mode IN ('FINITE_CAPACITY', 'INFINITE_CAPACITY')),
  include_sales_orders BOOLEAN NOT NULL DEFAULT TRUE,
  include_committed_mo_load BOOLEAN NOT NULL DEFAULT TRUE,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_RELEASED', 'RELEASED', 'SUPERSEDED')),
  total_planned_orders INTEGER NOT NULL DEFAULT 0 CHECK (total_planned_orders >= 0),
  total_bottleneck_count INTEGER NOT NULL DEFAULT 0 CHECK (total_bottleneck_count >= 0),
  total_exception_count INTEGER NOT NULL DEFAULT 0 CHECK (total_exception_count >= 0),
  estimated_total_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_total_cost >= 0),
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
  UNIQUE (organization_id, schedule_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_pp_schedules_updated_at
  BEFORE UPDATE ON pp_production_schedules
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pp_production_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_production_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_schedules ON pp_production_schedules
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON pp_production_schedules TO erp_app_runtime;

CREATE TABLE pp_planned_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  schedule_id UUID NOT NULL,
  demand_plan_id UUID NULL,
  planned_order_number VARCHAR(64) NOT NULL,
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  location_id UUID NOT NULL,
  routing_id UUID NULL,
  bom_revision_id UUID NULL,
  planned_qty NUMERIC(20, 4) NOT NULL CHECK (planned_qty > 0),
  priority VARCHAR(16) NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  priority_score INTEGER NOT NULL DEFAULT 50,
  required_date DATE NOT NULL,
  scheduled_start_date DATE NOT NULL,
  scheduled_end_date DATE NOT NULL CHECK (scheduled_end_date >= scheduled_start_date),
  estimated_duration_minutes NUMERIC(12, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_duration_minutes >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  estimated_cost NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_cost >= 0),
  material_readiness VARCHAR(24) NOT NULL DEFAULT 'AVAILABLE'
    CHECK (material_readiness IN ('AVAILABLE', 'SHORTAGE')),
  shortage_details JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED', 'RESCHEDULED', 'RELEASED', 'CANCELLED')),
  released_production_order_id UUID NULL,
  released_mo_number VARCHAR(64) NULL,
  released_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  released_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, planned_order_number),
  FOREIGN KEY (organization_id, schedule_id)
    REFERENCES pp_production_schedules(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, demand_plan_id)
    REFERENCES pp_demand_plans(organization_id, id) ON DELETE SET NULL,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, routing_id)
    REFERENCES mfg_routings(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bom_revision_id)
    REFERENCES bom_revisions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, released_production_order_id)
    REFERENCES mfg_production_orders(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_pp_planned_orders_updated_at
  BEFORE UPDATE ON pp_planned_orders
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pp_planned_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_planned_orders FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_planned_orders ON pp_planned_orders
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON pp_planned_orders TO erp_app_runtime;

CREATE TABLE pp_capacity_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  schedule_id UUID NOT NULL,
  planned_order_id UUID NULL,
  source_kind VARCHAR(24) NOT NULL DEFAULT 'PLANNED_ORDER'
    CHECK (source_kind IN ('COMMITTED_MO', 'PLANNED_ORDER')),
  work_center_id UUID NOT NULL,
  operation_seq INTEGER NOT NULL DEFAULT 10,
  allocation_date DATE NOT NULL,
  allocated_minutes NUMERIC(12, 4) NOT NULL CHECK (allocated_minutes >= 0),
  daily_capacity_minutes NUMERIC(12, 4) NOT NULL CHECK (daily_capacity_minutes >= 0),
  utilization_pct NUMERIC(8, 2) NOT NULL DEFAULT 0.00,
  is_overloaded BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, schedule_id)
    REFERENCES pp_production_schedules(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, planned_order_id)
    REFERENCES pp_planned_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, work_center_id)
    REFERENCES mfg_work_centers(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE pp_capacity_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_capacity_allocations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_cap_allocs ON pp_capacity_allocations
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, DELETE ON pp_capacity_allocations TO erp_app_runtime;

CREATE TABLE pp_planning_exceptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  schedule_id UUID NOT NULL,
  planned_order_id UUID NULL,
  work_center_id UUID NULL,
  product_id UUID NULL,
  exception_type VARCHAR(32) NOT NULL
    CHECK (exception_type IN ('BOTTLENECK_OVERLOAD', 'MATERIAL_SHORTAGE', 'PAST_DUE_DEMAND', 'CAPACITY_UNAVAILABLE')),
  severity VARCHAR(16) NOT NULL DEFAULT 'WARNING' CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
  resolution_status VARCHAR(16) NOT NULL DEFAULT 'OPEN' CHECK (resolution_status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
  exception_date DATE NULL,
  message TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, schedule_id)
    REFERENCES pp_production_schedules(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, planned_order_id)
    REFERENCES pp_planned_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, work_center_id)
    REFERENCES mfg_work_centers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_pp_exceptions_updated_at
  BEFORE UPDATE ON pp_planning_exceptions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE pp_planning_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_planning_exceptions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_exceptions ON pp_planning_exceptions
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON pp_planning_exceptions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Append-Only Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE pp_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('CAPACITY_CALENDAR', 'DEMAND_PLAN', 'SCHEDULE', 'PLANNED_ORDER', 'EXCEPTION', 'EXPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_pp_audit_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Production planning audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_pp_audit_events_immutable
  BEFORE UPDATE OR DELETE ON pp_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_pp_audit_event_immutability();

ALTER TABLE pp_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_audit_events ON pp_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON pp_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE pp_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE pp_idempotency_records (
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

ALTER TABLE pp_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE pp_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_pp_idempotency ON pp_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON pp_idempotency_records TO erp_app_runtime;
