-- 0040_init_fleet_management.sql
-- Phase 45: Fleet Management (Vehicles, Drivers, Assignments, Jurisdiction Compliance,
-- Trips & Mileage, Inspections/Incidents, Fuel & Operating Expenses, Maintenance Schedules)
-- Enforces FORCE ROW LEVEL SECURITY across all 12 fleet_* tables, PKR NUMERIC(20,4),
-- 7 fleet.* permissions (including sensitive driver/location restriction),
-- SOD_FLEET_EXPENSE_APPROVAL, and immutable fleet_audit_events.

-- ---------------------------------------------------------------------------
-- 1. Permissions, Role Backfills & Maker-Checker SoD
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('fleet.fleet.view', 'fleet', 'fleet', 'view', 'View fleet vehicles, summarized trips, maintenance schedules, compliance status, and cost reports', FALSE),
  ('fleet.vehicle.manage', 'fleet', 'vehicle', 'manage', 'Create, update, archive vehicles, compliance rules, vehicle documents, and maintenance schedules', FALSE),
  ('fleet.driver.manage', 'fleet', 'driver', 'manage', 'Create and update fleet driver profiles and vehicle-driver assignments', FALSE),
  ('fleet.driver_sensitive.view', 'fleet', 'driver_sensitive', 'view', 'View restricted driver license numbers, national IDs, personal contacts, and precise trip/incident GPS location data', TRUE),
  ('fleet.trip.manage', 'fleet', 'trip', 'manage', 'Plan, dispatch, complete fleet trips, record odometer mileage, inspections, and incident reports', FALSE),
  ('fleet.fuel_expense.create', 'fleet', 'fuel_expense', 'create', 'Record fleet fuel fills and vehicle operating expenses for review', FALSE),
  ('fleet.fuel_expense.approve', 'fleet', 'fuel_expense', 'approve', 'Approve or reject submitted fleet fuel and operating expense entries', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'fleet.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'fleet.fleet.view',
  'fleet.vehicle.manage',
  'fleet.driver.manage',
  'fleet.trip.manage',
  'fleet.fuel_expense.create'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'fleet.fleet.view',
  'fleet.driver_sensitive.view',
  'fleet.fuel_expense.approve'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('fleet.fleet.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT
  o.id,
  'SOD_FLEET_EXPENSE_APPROVAL',
  'Fleet Fuel & Expense Logger Cannot Self-Approve Posted Costs',
  'fleet.fuel_expense.create',
  'fleet.fuel_expense.approve',
  TRUE,
  'BLOCK'
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequences & Configurable Jurisdiction Compliance Rules
-- ---------------------------------------------------------------------------

CREATE TABLE fleet_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_fleet_seq_updated_at
  BEFORE UPDATE ON fleet_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_seq ON fleet_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_sequence_counters TO erp_app_runtime;

CREATE TABLE fleet_compliance_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  rule_code VARCHAR(64) NOT NULL,
  jurisdiction_code VARCHAR(48) NOT NULL,
  jurisdiction_name VARCHAR(160) NOT NULL,
  document_type VARCHAR(32) NOT NULL
    CHECK (document_type IN ('REGISTRATION', 'INSURANCE', 'FITNESS_CERT', 'ROUTE_PERMIT', 'EMISSIONS', 'TAX_TOKEN')),
  renewal_period_months INTEGER NOT NULL DEFAULT 12 CHECK (renewal_period_months >= 1),
  warning_days_before_expiry INTEGER NOT NULL DEFAULT 30 CHECK (warning_days_before_expiry >= 0),
  is_mandatory BOOLEAN NOT NULL DEFAULT TRUE,
  block_dispatch_on_expiry BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, rule_code)
);

CREATE TRIGGER trg_fleet_compliance_rules_updated_at
  BEFORE UPDATE ON fleet_compliance_rules
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_compliance_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_compliance_rules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_compliance_rules ON fleet_compliance_rules
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_compliance_rules TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Vehicles & Vehicle Compliance Documents
-- ---------------------------------------------------------------------------

CREATE TABLE fleet_vehicles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  home_location_id UUID NOT NULL,
  asset_id UUID NULL,
  vehicle_code VARCHAR(64) NOT NULL,
  plate_number VARCHAR(48) NOT NULL,
  vin_or_chassis VARCHAR(80) NULL,
  make VARCHAR(80) NOT NULL,
  model VARCHAR(80) NOT NULL,
  model_year INTEGER NOT NULL CHECK (model_year BETWEEN 1970 AND 2100),
  vehicle_type VARCHAR(24) NOT NULL DEFAULT 'VAN'
    CHECK (vehicle_type IN ('VAN', 'TRUCK', 'PICKUP', 'SEDAN', 'MOTORCYCLE', 'REEFER')),
  fuel_type VARCHAR(24) NOT NULL DEFAULT 'DIESEL'
    CHECK (fuel_type IN ('PETROL', 'DIESEL', 'CNG', 'HYBRID', 'ELECTRIC')),
  ownership_type VARCHAR(24) NOT NULL DEFAULT 'OWNED'
    CHECK (ownership_type IN ('OWNED', 'LEASED', 'CONTRACTED')),
  jurisdiction_code VARCHAR(48) NOT NULL DEFAULT 'PK-FED',
  payload_capacity_kg NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (payload_capacity_kg >= 0),
  current_odometer_km NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (current_odometer_km >= 0),
  acquisition_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (acquisition_cost_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'IN_MAINTENANCE', 'OUT_OF_SERVICE', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, vehicle_code),
  UNIQUE (organization_id, plate_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, home_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_fleet_vehicles_lookup
  ON fleet_vehicles (organization_id, status, jurisdiction_code, created_at DESC);

CREATE TRIGGER trg_fleet_vehicles_updated_at
  BEFORE UPDATE ON fleet_vehicles
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_vehicles ON fleet_vehicles
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_vehicles TO erp_app_runtime;

CREATE TABLE fleet_vehicle_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  vehicle_id UUID NOT NULL,
  document_type VARCHAR(32) NOT NULL
    CHECK (document_type IN ('REGISTRATION', 'INSURANCE', 'FITNESS_CERT', 'ROUTE_PERMIT', 'EMISSIONS', 'TAX_TOKEN')),
  jurisdiction_code VARCHAR(48) NOT NULL,
  document_number VARCHAR(120) NOT NULL,
  issuer_name VARCHAR(160) NULL,
  issue_date DATE NOT NULL,
  expiry_date DATE NOT NULL,
  renewal_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (renewal_cost_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, vehicle_id)
    REFERENCES fleet_vehicles(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_fleet_vehicle_docs_lookup
  ON fleet_vehicle_documents (organization_id, vehicle_id, document_type, expiry_date);

CREATE TRIGGER trg_fleet_vehicle_docs_updated_at
  BEFORE UPDATE ON fleet_vehicle_documents
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_vehicle_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicle_documents FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_vehicle_docs ON fleet_vehicle_documents
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_vehicle_documents TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Drivers & Exclusive Vehicle Assignments
-- ---------------------------------------------------------------------------

CREATE TABLE fleet_drivers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NULL,
  driver_code VARCHAR(64) NOT NULL,
  full_name VARCHAR(160) NOT NULL,
  license_class VARCHAR(32) NOT NULL DEFAULT 'LTV',
  license_expiry_date DATE NOT NULL,
  -- Sensitive PII fields masked unless caller holds fleet.driver_sensitive.view
  license_number VARCHAR(80) NOT NULL,
  national_id VARCHAR(64) NULL,
  personal_phone VARCHAR(48) NULL,
  home_address TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, driver_code),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_fleet_drivers_updated_at
  BEFORE UPDATE ON fleet_drivers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_drivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_drivers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_drivers ON fleet_drivers
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_drivers TO erp_app_runtime;

CREATE TABLE fleet_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  assignment_number VARCHAR(64) NOT NULL,
  vehicle_id UUID NOT NULL,
  driver_id UUID NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NULL,
  start_odometer_km NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (start_odometer_km >= 0),
  end_odometer_km NUMERIC(14, 2) NULL CHECK (end_odometer_km IS NULL OR end_odometer_km >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'COMPLETED', 'CANCELLED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, assignment_number),
  FOREIGN KEY (organization_id, vehicle_id)
    REFERENCES fleet_vehicles(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, driver_id)
    REFERENCES fleet_drivers(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_fleet_active_vehicle_assignment
  ON fleet_assignments (organization_id, vehicle_id)
  WHERE status = 'ACTIVE';

CREATE TRIGGER trg_fleet_assignments_updated_at
  BEFORE UPDATE ON fleet_assignments
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_assignments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_assignments ON fleet_assignments
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_assignments TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Trips (Logistics Route/Shipment Linkage), Inspections & Incidents
-- ---------------------------------------------------------------------------

CREATE TABLE fleet_trips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  trip_number VARCHAR(64) NOT NULL,
  vehicle_id UUID NOT NULL,
  driver_id UUID NULL,
  route_id UUID NULL,
  shipment_id UUID NULL,
  trip_date DATE NOT NULL,
  origin_label VARCHAR(160) NOT NULL,
  destination_label VARCHAR(160) NOT NULL,
  -- Sensitive exact coordinates masked unless caller holds fleet.driver_sensitive.view
  start_gps_coords VARCHAR(80) NULL,
  end_gps_coords VARCHAR(80) NULL,
  live_location_note TEXT NULL,
  start_odometer_km NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (start_odometer_km >= 0),
  end_odometer_km NUMERIC(14, 2) NULL CHECK (end_odometer_km IS NULL OR end_odometer_km >= 0),
  distance_km NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (distance_km >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, trip_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, vehicle_id)
    REFERENCES fleet_vehicles(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, driver_id)
    REFERENCES fleet_drivers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, route_id)
    REFERENCES log_routes(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, shipment_id)
    REFERENCES log_shipments(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_fleet_trips_lookup
  ON fleet_trips (organization_id, vehicle_id, status, trip_date DESC);

CREATE TRIGGER trg_fleet_trips_updated_at
  BEFORE UPDATE ON fleet_trips
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_trips FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_trips ON fleet_trips
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_trips TO erp_app_runtime;

CREATE TABLE fleet_inspections_and_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  record_number VARCHAR(64) NOT NULL,
  record_kind VARCHAR(24) NOT NULL CHECK (record_kind IN ('INSPECTION', 'INCIDENT')),
  vehicle_id UUID NOT NULL,
  driver_id UUID NULL,
  trip_id UUID NULL,
  category_or_severity VARCHAR(32) NOT NULL,
  occurred_on DATE NOT NULL,
  odometer_km NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (odometer_km >= 0),
  passed_flag BOOLEAN NULL,
  summary TEXT NOT NULL,
  -- Sensitive exact incident location masked unless caller holds fleet.driver_sensitive.view
  location_detail TEXT NULL,
  repair_estimate_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (repair_estimate_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'PASSED', 'ACTION_REQUIRED', 'RESOLVED', 'CLOSED')),
  resolution_notes TEXT NULL,
  recorded_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  resolved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  resolved_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, record_number),
  FOREIGN KEY (organization_id, vehicle_id)
    REFERENCES fleet_vehicles(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, driver_id)
    REFERENCES fleet_drivers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, trip_id)
    REFERENCES fleet_trips(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_fleet_inspections_incidents_updated_at
  BEFORE UPDATE ON fleet_inspections_and_incidents
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_inspections_and_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_inspections_and_incidents FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_inspections_incidents ON fleet_inspections_and_incidents
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_inspections_and_incidents TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Fuel & Operating Expenses (PKR, SoD) & Maintenance Schedules
-- ---------------------------------------------------------------------------

CREATE TABLE fleet_fuel_and_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entry_number VARCHAR(64) NOT NULL,
  entry_kind VARCHAR(24) NOT NULL
    CHECK (entry_kind IN ('FUEL', 'TOLL', 'PARKING', 'INSURANCE', 'REGISTRATION', 'REPAIR', 'OTHER')),
  vehicle_id UUID NOT NULL,
  driver_id UUID NULL,
  trip_id UUID NULL,
  entry_date DATE NOT NULL,
  odometer_km NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (odometer_km >= 0),
  fuel_liters NUMERIC(12, 3) NULL CHECK (fuel_liters IS NULL OR fuel_liters > 0),
  unit_price_pkr NUMERIC(20, 4) NULL CHECK (unit_price_pkr IS NULL OR unit_price_pkr >= 0),
  total_amount_pkr NUMERIC(20, 4) NOT NULL CHECK (total_amount_pkr > 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  vendor_name VARCHAR(160) NULL,
  invoice_ref VARCHAR(120) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'SUBMITTED'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED')),
  notes TEXT NULL,
  decision_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, entry_number),
  FOREIGN KEY (organization_id, vehicle_id)
    REFERENCES fleet_vehicles(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, driver_id)
    REFERENCES fleet_drivers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, trip_id)
    REFERENCES fleet_trips(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_fleet_fuel_expenses_lookup
  ON fleet_fuel_and_expenses (organization_id, vehicle_id, status, entry_date DESC);

CREATE TRIGGER trg_fleet_fuel_expenses_updated_at
  BEFORE UPDATE ON fleet_fuel_and_expenses
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_fuel_and_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_fuel_and_expenses FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_fuel_expenses ON fleet_fuel_and_expenses
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_fuel_and_expenses TO erp_app_runtime;

CREATE TABLE fleet_maintenance_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  schedule_number VARCHAR(64) NOT NULL,
  vehicle_id UUID NOT NULL,
  service_name VARCHAR(160) NOT NULL,
  maintenance_type VARCHAR(24) NOT NULL DEFAULT 'PREVENTIVE'
    CHECK (maintenance_type IN ('PREVENTIVE', 'CORRECTIVE', 'STATUTORY')),
  interval_km NUMERIC(12, 2) NULL CHECK (interval_km IS NULL OR interval_km > 0),
  interval_days INTEGER NULL CHECK (interval_days IS NULL OR interval_days > 0),
  last_service_date DATE NULL,
  last_service_odometer_km NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (last_service_odometer_km >= 0),
  next_due_date DATE NULL,
  next_due_odometer_km NUMERIC(14, 2) NULL CHECK (next_due_odometer_km IS NULL OR next_due_odometer_km >= 0),
  estimated_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (estimated_cost_pkr >= 0),
  actual_cost_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (actual_cost_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  maintenance_work_order_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'SCHEDULED'
    CHECK (status IN ('SCHEDULED', 'DUE_SOON', 'OVERDUE', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  completed_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, schedule_number),
  FOREIGN KEY (organization_id, vehicle_id)
    REFERENCES fleet_vehicles(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_fleet_maintenance_schedules_updated_at
  BEFORE UPDATE ON fleet_maintenance_schedules
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE fleet_maintenance_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_maintenance_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_maintenance_schedules ON fleet_maintenance_schedules
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON fleet_maintenance_schedules TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. Append-Only Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE fleet_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('COMPLIANCE_RULE', 'VEHICLE', 'VEHICLE_DOC', 'DRIVER', 'ASSIGNMENT', 'TRIP', 'INSPECTION_INCIDENT', 'FUEL_EXPENSE', 'MAINTENANCE_SCHEDULE', 'EXPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_fleet_audit_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Fleet audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_fleet_audit_events_immutable
  BEFORE UPDATE OR DELETE ON fleet_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_fleet_audit_event_immutability();

ALTER TABLE fleet_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_audit_events ON fleet_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON fleet_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE fleet_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE fleet_idempotency_records (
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

ALTER TABLE fleet_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_fleet_idempotency ON fleet_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON fleet_idempotency_records TO erp_app_runtime;
