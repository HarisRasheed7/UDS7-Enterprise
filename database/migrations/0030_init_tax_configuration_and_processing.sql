-- 0030_init_tax_configuration_and_processing.sql
-- Phase 35 Tax Configuration & Tax Processing (PRD Sec 18 / PHASES.md Phase 35):
-- Seeds 8 finance.tax.* permissions, backfills system roles & 2 SoD policies,
-- and creates 11 FORCE ROW LEVEL SECURITY tables covering:
-- Sequence Counters, Jurisdictions, Tax Codes, Versioned Rates, Tax Groups & Items,
-- Tax Exemptions, Tax Transactions (Snapshots), Transaction Lines, Audit Events, and Idempotency.

-- 1. Seed Phase 35 finance.tax.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('finance.tax.view', 'finance', 'tax', 'view', 'View tax jurisdictions, tax codes, versioned rates, exemptions, tax transactions, and reports', FALSE),
  ('finance.tax.config_manage', 'finance', 'tax', 'config_manage', 'Configure tax jurisdictions, tax codes, effective-dated rate versions, tax groups, and GL mappings', TRUE),
  ('finance.tax.exemption_manage', 'finance', 'tax', 'exemption_manage', 'Create and submit tax exemption certificates for customers, suppliers, or products', TRUE),
  ('finance.tax.exemption_approve', 'finance', 'tax', 'exemption_approve', 'Approve or revoke tax exemption certificates (SoD)', TRUE),
  ('finance.tax.calculate', 'finance', 'tax', 'calculate', 'Evaluate deterministic tax breakdowns and prepare draft tax transactions', FALSE),
  ('finance.tax.post', 'finance', 'tax', 'post', 'Post and lock tax transaction evidence snapshots and GL tax entries (SoD)', TRUE),
  ('finance.tax.reverse', 'finance', 'tax', 'reverse', 'Reverse posted tax transactions and compensating GL journals', TRUE),
  ('finance.tax.export', 'finance', 'tax', 'export', 'Export tax liability summary and compliance return datasets', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'finance.tax.view',
  'finance.tax.config_manage',
  'finance.tax.exemption_manage',
  'finance.tax.exemption_approve',
  'finance.tax.calculate',
  'finance.tax.post',
  'finance.tax.reverse',
  'finance.tax.export'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'FINANCE_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('finance.tax.view')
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
    ('SOD_TAX_EXEMPTION_APPROVAL', 'Tax Exemption Preparer Cannot Self-Approve Certificate', 'finance.tax.exemption_manage', 'finance.tax.exemption_approve'),
    ('SOD_TAX_POST_MAKER_CHECKER', 'Tax Transaction Preparer Cannot Self-Post Tax Entry', 'finance.tax.calculate', 'finance.tax.post')
) AS pol(code, name, perm_a, perm_b)
WHERE NOT EXISTS (
  SELECT 1 FROM sod_policies sp
  WHERE sp.organization_id = o.id AND sp.code = pol.code
);

-- ---------------------------------------------------------------------------
-- 2. Tax Sequence Counters & Jurisdictions
-- ---------------------------------------------------------------------------

CREATE TABLE tax_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_tax_sequence_counters_updated_at
  BEFORE UPDATE ON tax_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE tax_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_sequence_counters ON tax_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON tax_sequence_counters TO erp_app_runtime;

CREATE TABLE tax_jurisdictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  jurisdiction_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  country_code CHAR(2) NOT NULL,
  region_code VARCHAR(48) NULL,
  authority_name VARCHAR(160) NULL,
  filing_frequency VARCHAR(24) NOT NULL DEFAULT 'MONTHLY'
    CHECK (filing_frequency IN ('MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL')),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, jurisdiction_code)
);

CREATE TRIGGER trg_tax_jurisdictions_updated_at
  BEFORE UPDATE ON tax_jurisdictions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE tax_jurisdictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_jurisdictions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_jurisdictions ON tax_jurisdictions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON tax_jurisdictions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Configurable Tax Codes & Versioned Effective-Dated Rates
-- ---------------------------------------------------------------------------

CREATE TABLE tax_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  jurisdiction_id UUID NULL,
  tax_profile_id UUID NULL,
  tax_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  tax_category VARCHAR(24) NOT NULL DEFAULT 'GST_VAT'
    CHECK (tax_category IN ('GST_VAT', 'SALES_TAX', 'WITHHOLDING', 'EXCISE', 'CUSTOMS', 'SURCHARGE', 'ZERO_RATED', 'EXEMPT')),
  scope_type VARCHAR(24) NOT NULL DEFAULT 'BOTH'
    CHECK (scope_type IN ('SALES', 'PURCHASE', 'BOTH', 'WITHHOLDING')),
  output_tax_account_id UUID NULL,
  input_tax_account_id UUID NULL,
  withholding_account_id UUID NULL,
  rounding_mode VARCHAR(24) NOT NULL DEFAULT 'HALF_UP'
    CHECK (rounding_mode IN ('HALF_UP', 'HALF_EVEN', 'CEIL', 'FLOOR')),
  rounding_precision SMALLINT NOT NULL DEFAULT 2 CHECK (rounding_precision BETWEEN 0 AND 4),
  is_recoverable BOOLEAN NOT NULL DEFAULT TRUE,
  is_compound BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, tax_code),
  FOREIGN KEY (organization_id, jurisdiction_id)
    REFERENCES tax_jurisdictions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_profile_id)
    REFERENCES tax_profiles(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, output_tax_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, input_tax_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, withholding_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_tax_codes_org_active
  ON tax_codes (organization_id, is_active, scope_type);

CREATE TRIGGER trg_tax_codes_updated_at
  BEFORE UPDATE ON tax_codes
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE tax_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_codes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_codes ON tax_codes
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON tax_codes TO erp_app_runtime;

CREATE TABLE tax_rate_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  tax_code_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  rate_percent NUMERIC(10, 6) NOT NULL CHECK (rate_percent >= 0 AND rate_percent <= 100),
  effective_from DATE NOT NULL,
  effective_to DATE NULL CHECK (effective_to IS NULL OR effective_to >= effective_from),
  is_inclusive BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'ARCHIVED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (tax_code_id, version_number),
  FOREIGN KEY (organization_id, tax_code_id)
    REFERENCES tax_codes(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_tax_rate_versions_lookup
  ON tax_rate_versions (organization_id, tax_code_id, status, effective_from DESC);

ALTER TABLE tax_rate_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_rate_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_rate_versions ON tax_rate_versions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON tax_rate_versions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Multi-Component Tax Groups & Group Items
-- ---------------------------------------------------------------------------

CREATE TABLE tax_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  group_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  scope_type VARCHAR(24) NOT NULL DEFAULT 'BOTH'
    CHECK (scope_type IN ('SALES', 'PURCHASE', 'BOTH')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, group_code)
);

CREATE TRIGGER trg_tax_groups_updated_at
  BEFORE UPDATE ON tax_groups
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE tax_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_groups FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_groups ON tax_groups
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON tax_groups TO erp_app_runtime;

CREATE TABLE tax_group_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  group_id UUID NOT NULL,
  tax_code_id UUID NOT NULL,
  sequence_no INTEGER NOT NULL CHECK (sequence_no >= 1),
  apply_on VARCHAR(24) NOT NULL DEFAULT 'BASE'
    CHECK (apply_on IN ('BASE', 'COMPOUND_ON_PREVIOUS')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (group_id, sequence_no),
  UNIQUE (group_id, tax_code_id),
  FOREIGN KEY (organization_id, group_id)
    REFERENCES tax_groups(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, tax_code_id)
    REFERENCES tax_codes(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE tax_group_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_group_items FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_group_items ON tax_group_items
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON tax_group_items TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Tax Exemptions (With Document Link & Maker-Checker SoD)
-- ---------------------------------------------------------------------------

CREATE TABLE tax_exemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  certificate_number VARCHAR(64) NOT NULL,
  party_type VARCHAR(24) NOT NULL
    CHECK (party_type IN ('CUSTOMER', 'SUPPLIER', 'PRODUCT', 'TRANSACTION')),
  customer_id UUID NULL,
  supplier_id UUID NULL,
  product_id UUID NULL,
  tax_code_id UUID NULL,
  exemption_rate_pct NUMERIC(6, 2) NOT NULL DEFAULT 100.00 CHECK (exemption_rate_pct >= 0 AND exemption_rate_pct <= 100),
  effective_from DATE NOT NULL,
  effective_to DATE NULL CHECK (effective_to IS NULL OR effective_to >= effective_from),
  document_id UUID NULL,
  reason TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REVOKED', 'EXPIRED')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  revoked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, certificate_number),
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_code_id)
    REFERENCES tax_codes(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, document_id)
    REFERENCES documents(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_tax_exemptions_lookup
  ON tax_exemptions (organization_id, status, party_type, effective_from);

CREATE TRIGGER trg_tax_exemptions_updated_at
  BEFORE UPDATE ON tax_exemptions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE tax_exemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_exemptions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_exemptions ON tax_exemptions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON tax_exemptions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Immutable Posted Tax Transactions & Breakdown Snapshots
-- ---------------------------------------------------------------------------

CREATE TABLE tax_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  tax_tx_number VARCHAR(64) NOT NULL,
  source_module VARCHAR(48) NOT NULL DEFAULT 'TAX',
  source_document_type VARCHAR(48) NOT NULL DEFAULT 'TAX_INVOICE',
  source_document_id UUID NULL,
  source_document_number VARCHAR(64) NULL,
  transaction_date DATE NOT NULL,
  direction VARCHAR(24) NOT NULL
    CHECK (direction IN ('OUTPUT_SALE', 'INPUT_PURCHASE', 'WITHHOLDING', 'ADJUSTMENT')),
  party_type VARCHAR(24) NULL CHECK (party_type IS NULL OR party_type IN ('CUSTOMER', 'SUPPLIER', 'INTERNAL')),
  party_id UUID NULL,
  jurisdiction_id UUID NULL,
  tax_group_id UUID NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  functional_currency CHAR(3) NOT NULL DEFAULT 'PKR',
  exchange_rate NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  base_amount NUMERIC(20, 4) NOT NULL,
  taxable_amount NUMERIC(20, 4) NOT NULL,
  exempt_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  tax_amount NUMERIC(20, 4) NOT NULL,
  withholding_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  gross_amount NUMERIC(20, 4) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'CALCULATED'
    CHECK (status IN ('CALCULATED', 'POSTED', 'REVERSED')),
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  notes TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, tax_tx_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, jurisdiction_id)
    REFERENCES tax_jurisdictions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_group_id)
    REFERENCES tax_groups(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_tax_transactions_org_idemp
  ON tax_transactions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_tax_transactions_org_date_dir
  ON tax_transactions (organization_id, transaction_date DESC, direction, status);

CREATE OR REPLACE FUNCTION app.enforce_tax_tx_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'Posted tax transaction % cannot be deleted; issue a reversal.', OLD.tax_tx_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('POSTED', 'REVERSED') THEN
    IF NEW.base_amount <> OLD.base_amount
       OR NEW.taxable_amount <> OLD.taxable_amount
       OR NEW.exempt_amount <> OLD.exempt_amount
       OR NEW.tax_amount <> OLD.tax_amount
       OR NEW.withholding_amount <> OLD.withholding_amount
       OR NEW.gross_amount <> OLD.gross_amount
       OR NEW.currency_code <> OLD.currency_code THEN
      RAISE EXCEPTION 'Posted tax transaction % financial evidence snapshots are immutable; issue a reversal instead.', OLD.tax_tx_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_tax_transactions_immutable
  BEFORE UPDATE OR DELETE ON tax_transactions
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_tax_tx_immutability();

CREATE TRIGGER trg_tax_transactions_updated_at
  BEFORE UPDATE ON tax_transactions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE tax_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_transactions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_transactions ON tax_transactions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON tax_transactions TO erp_app_runtime;

CREATE TABLE tax_transaction_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  tax_transaction_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  tax_code_id UUID NOT NULL,
  tax_rate_version_id UUID NOT NULL,
  exemption_id UUID NULL,
  tax_code_snapshot VARCHAR(48) NOT NULL,
  tax_category_snapshot VARCHAR(24) NOT NULL,
  rate_percent_snapshot NUMERIC(10, 6) NOT NULL,
  is_inclusive_snapshot BOOLEAN NOT NULL,
  rounding_mode_snapshot VARCHAR(24) NOT NULL,
  rounding_precision_snapshot SMALLINT NOT NULL,
  gl_account_id UUID NULL,
  base_amount NUMERIC(20, 4) NOT NULL,
  taxable_amount NUMERIC(20, 4) NOT NULL,
  exempt_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  tax_amount NUMERIC(20, 4) NOT NULL,
  withholding_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (tax_transaction_id, line_number),
  FOREIGN KEY (organization_id, tax_transaction_id)
    REFERENCES tax_transactions(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, tax_code_id)
    REFERENCES tax_codes(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_rate_version_id)
    REFERENCES tax_rate_versions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, exemption_id)
    REFERENCES tax_exemptions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_tax_tx_lines_tx
  ON tax_transaction_lines (organization_id, tax_transaction_id, line_number);

ALTER TABLE tax_transaction_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_transaction_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_transaction_lines ON tax_transaction_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, DELETE ON tax_transaction_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. Append-Only Tax Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE tax_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('JURISDICTION', 'TAX_CODE', 'TAX_RATE', 'TAX_GROUP', 'EXEMPTION', 'TAX_TRANSACTION', 'TAX_REPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_tax_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Tax audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_tax_audit_events_immutable
  BEFORE UPDATE OR DELETE ON tax_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_tax_event_immutability();

ALTER TABLE tax_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_audit_events ON tax_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON tax_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE tax_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE tax_idempotency_records (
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

ALTER TABLE tax_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tax_idempotency_records ON tax_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON tax_idempotency_records TO erp_app_runtime;
