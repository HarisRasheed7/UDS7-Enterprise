-- 0039_init_logistics_delivery_shipment.sql
-- Phase 44: Logistics, Delivery Orders, Carrier Integration & Shipment Tracking
-- Enforces FORCE ROW LEVEL SECURITY across 9 tables, PKR NUMERIC(20,4) precision,
-- 6 logistics.* permissions, SOD_LOGISTICS_DELIVERY_HANDOFF, immutable audit logs,
-- carriers (connector-key only, zero module secrets), routes, shipments & lines,
-- tracking timeline events, and proof of delivery (POD) / failed-delivery recovery.

-- ---------------------------------------------------------------------------
-- 1. Logistics Permissions, Role Backfills & Maker-Checker SoD
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('logistics.logistics.view', 'logistics', 'logistics', 'view', 'View carriers, delivery routes, shipments, tracking timelines, proof of delivery, and logistics KPIs', FALSE),
  ('logistics.carrier.manage', 'logistics', 'carrier', 'manage', 'Create, update, and configure carriers, integration connector keys, rates, and delivery routes', FALSE),
  ('logistics.shipment.create', 'logistics', 'shipment', 'create', 'Create delivery shipments for sales orders and schedule dispatch dates', FALSE),
  ('logistics.shipment.pack', 'logistics', 'shipment', 'pack', 'Execute shipment picking and packing confirmations prior to dispatch', FALSE),
  ('logistics.shipment.dispatch', 'logistics', 'shipment', 'dispatch', 'Dispatch packed shipments, trigger inventory/sales delivery handoff, and retry carrier sync', TRUE),
  ('logistics.pod.record', 'logistics', 'pod', 'record', 'Record tracking events, proof of delivery, failed delivery outcomes, and initiate sales return handoffs', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'logistics.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'logistics.logistics.view',
  'logistics.carrier.manage',
  'logistics.shipment.create',
  'logistics.shipment.pack',
  'logistics.shipment.dispatch'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'logistics.logistics.view',
  'logistics.pod.record'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('logistics.logistics.view')
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT
  o.id,
  'SOD_LOGISTICS_DELIVERY_HANDOFF',
  'Shipment Dispatcher Cannot Self-Confirm Final Proof of Delivery',
  'logistics.shipment.dispatch',
  'logistics.pod.record',
  TRUE,
  'BLOCK'
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequences, Carriers & Routes
-- ---------------------------------------------------------------------------

CREATE TABLE log_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_log_seq_updated_at
  BEFORE UPDATE ON log_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE log_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_seq ON log_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON log_sequence_counters TO erp_app_runtime;

CREATE TABLE log_carriers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  carrier_code VARCHAR(64) NOT NULL,
  carrier_name VARCHAR(160) NOT NULL,
  carrier_type VARCHAR(24) NOT NULL DEFAULT 'COURIER'
    CHECK (carrier_type IN ('INTERNAL_FLEET', 'COURIER', 'FREIGHT', 'THIRD_PARTY_API')),
  integration_connector_key VARCHAR(120) NULL,
  tracking_url_template VARCHAR(255) NULL,
  default_charge_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (default_charge_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  service_levels JSONB NOT NULL DEFAULT '["STANDARD","EXPRESS"]'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, carrier_code)
);

CREATE TRIGGER trg_log_carriers_updated_at
  BEFORE UPDATE ON log_carriers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE log_carriers ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_carriers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_carriers ON log_carriers
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON log_carriers TO erp_app_runtime;

CREATE TABLE log_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  route_code VARCHAR(64) NOT NULL,
  route_name VARCHAR(160) NOT NULL,
  origin_location_id UUID NOT NULL,
  destination_zone VARCHAR(120) NOT NULL,
  distance_km NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (distance_km >= 0),
  estimated_transit_hours INTEGER NOT NULL DEFAULT 24 CHECK (estimated_transit_hours >= 1),
  base_rate_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (base_rate_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, route_code),
  FOREIGN KEY (organization_id, origin_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_log_routes_updated_at
  BEFORE UPDATE ON log_routes
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE log_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_routes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_routes ON log_routes
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON log_routes TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Shipments, Shipment Lines, Tracking Events & Proof of Delivery
-- ---------------------------------------------------------------------------

CREATE TABLE log_shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NOT NULL,
  branch_id UUID NULL,
  shipment_number VARCHAR(64) NOT NULL,
  sales_order_id UUID NULL,
  sales_delivery_id UUID NULL,
  customer_id UUID NULL,
  carrier_id UUID NULL,
  route_id UUID NULL,
  origin_location_id UUID NOT NULL,
  warehouse_id UUID NULL,
  service_level VARCHAR(32) NOT NULL DEFAULT 'STANDARD',
  tracking_number VARCHAR(120) NULL,
  tracking_url VARCHAR(255) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PICKING', 'PACKED', 'DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED_DELIVERY', 'RETURN_REQUESTED', 'CANCELLED')),
  carrier_sync_status VARCHAR(24) NOT NULL DEFAULT 'NOT_REQUIRED'
    CHECK (carrier_sync_status IN ('NOT_REQUIRED', 'PENDING', 'SYNCED', 'FAILED', 'RETRYING')),
  carrier_retry_count INTEGER NOT NULL DEFAULT 0 CHECK (carrier_retry_count >= 0),
  carrier_last_error TEXT NULL,
  shipping_charge_pkr NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (shipping_charge_pkr >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  scheduled_dispatch_date DATE NOT NULL,
  estimated_delivery_date DATE NULL,
  dispatched_at TIMESTAMPTZ NULL,
  delivered_at TIMESTAMPTZ NULL,
  destination_address TEXT NULL,
  notes TEXT NULL,
  cancellation_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  packed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  dispatched_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, shipment_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_order_id)
    REFERENCES sales_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_delivery_id)
    REFERENCES sales_deliveries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, carrier_id)
    REFERENCES log_carriers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, route_id)
    REFERENCES log_routes(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, origin_location_id)
    REFERENCES locations(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, warehouse_id)
    REFERENCES warehouses(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_log_shipments_lookup
  ON log_shipments (organization_id, status, sales_order_id, created_at DESC);

CREATE TRIGGER trg_log_shipments_updated_at
  BEFORE UPDATE ON log_shipments
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE log_shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_shipments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_shipments ON log_shipments
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON log_shipments TO erp_app_runtime;

CREATE TABLE log_shipment_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  shipment_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  sales_order_line_id UUID NULL,
  sales_delivery_line_id UUID NULL,
  product_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  planned_qty NUMERIC(20, 4) NOT NULL CHECK (planned_qty > 0),
  picked_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (picked_qty >= 0),
  packed_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (packed_qty >= 0),
  shipped_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (shipped_qty >= 0),
  delivered_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (delivered_qty >= 0),
  returned_qty NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (returned_qty >= 0),
  batch_number VARCHAR(100) NULL,
  package_label VARCHAR(80) NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, shipment_id, line_number),
  FOREIGN KEY (organization_id, shipment_id)
    REFERENCES log_shipments(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, sales_order_line_id)
    REFERENCES sales_order_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_delivery_line_id)
    REFERENCES sales_delivery_lines(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, uom_id)
    REFERENCES units_of_measure(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_log_shipment_lines_updated_at
  BEFORE UPDATE ON log_shipment_lines
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE log_shipment_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_shipment_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_shipment_lines ON log_shipment_lines
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON log_shipment_lines TO erp_app_runtime;

CREATE TABLE log_tracking_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  shipment_id UUID NOT NULL,
  event_status VARCHAR(32) NOT NULL,
  location_label VARCHAR(160) NULL,
  carrier_event_code VARCHAR(64) NULL,
  event_note TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  recorded_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, shipment_id)
    REFERENCES log_shipments(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_log_tracking_events_lookup
  ON log_tracking_events (organization_id, shipment_id, occurred_at DESC);

ALTER TABLE log_tracking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_tracking_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_tracking_events ON log_tracking_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON log_tracking_events TO erp_app_runtime;

CREATE TABLE log_proof_of_delivery (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  shipment_id UUID NOT NULL,
  pod_number VARCHAR(64) NOT NULL,
  delivery_outcome VARCHAR(24) NOT NULL
    CHECK (delivery_outcome IN ('DELIVERED_FULL', 'DELIVERED_PARTIAL', 'REFUSED', 'UNDELIVERABLE')),
  recipient_name VARCHAR(160) NULL,
  recipient_contact VARCHAR(80) NULL,
  signature_ref VARCHAR(160) NULL,
  photo_ref VARCHAR(255) NULL,
  failure_reason TEXT NULL,
  sales_return_id UUID NULL,
  notes TEXT NULL,
  captured_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, pod_number),
  UNIQUE (organization_id, shipment_id),
  FOREIGN KEY (organization_id, shipment_id)
    REFERENCES log_shipments(organization_id, id) ON DELETE CASCADE
);

CREATE TRIGGER trg_log_pod_updated_at
  BEFORE UPDATE ON log_proof_of_delivery
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE log_proof_of_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_proof_of_delivery FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_pod ON log_proof_of_delivery
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON log_proof_of_delivery TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Append-Only Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE log_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('CARRIER', 'ROUTE', 'SHIPMENT', 'TRACKING', 'POD', 'RETURN_HANDOFF', 'EXPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_log_audit_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Logistics audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_log_audit_events_immutable
  BEFORE UPDATE OR DELETE ON log_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_log_audit_event_immutability();

ALTER TABLE log_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_audit_events ON log_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON log_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE log_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE log_idempotency_records (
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

ALTER TABLE log_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE log_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_log_idempotency ON log_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON log_idempotency_records TO erp_app_runtime;
