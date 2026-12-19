-- 0028_init_expense_management.sql
-- Phase 33 Expense Management & Reimbursements:
-- Seeds 9 finance.expenses.* permissions, backfills system roles & 3 SoD policies,
-- and creates 10 FORCE ROW LEVEL SECURITY tables covering:
-- Sequence Counters, Expense Control Settings, Cost Centers/Projects, Expense Categories,
-- Employee Advances, Expense Claims, Claim Lines, Reimbursements, Audit Events, and Idempotency.

-- 1. Seed Phase 33 finance.expenses.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('finance.expenses.view', 'finance', 'expenses', 'view', 'View expense categories, cost centers, claims, advances, reimbursements, and GL reconciliation', FALSE),
  ('finance.expenses.config_manage', 'finance', 'expenses', 'config_manage', 'Configure expense control settings, categories, policies, mileage rates, and cost centers', TRUE),
  ('finance.expenses.claim_manage', 'finance', 'expenses', 'claim_manage', 'Create, update, submit, and recall expense claims and attach receipt evidence', FALSE),
  ('finance.expenses.claim_approve', 'finance', 'expenses', 'claim_approve', 'Approve, return, or reject submitted expense claims (SoD)', TRUE),
  ('finance.expenses.advance_manage', 'finance', 'expenses', 'advance_manage', 'Issue, disburse, and settle employee expense advances', TRUE),
  ('finance.expenses.reimburse', 'finance', 'expenses', 'reimburse', 'Release expense reimbursements and record cash/bank payouts (SoD)', TRUE),
  ('finance.expenses.post', 'finance', 'expenses', 'post', 'Post approved expense claims to the General Ledger', TRUE),
  ('finance.expenses.reverse', 'finance', 'expenses', 'reverse', 'Reverse posted expense claims, advances, or reimbursements', TRUE),
  ('finance.expenses.reconcile', 'finance', 'expenses', 'reconcile', 'Reconcile expense clearing subledger against General Ledger control account', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'finance.expenses.view',
  'finance.expenses.config_manage',
  'finance.expenses.claim_manage',
  'finance.expenses.claim_approve',
  'finance.expenses.advance_manage',
  'finance.expenses.reimburse',
  'finance.expenses.post',
  'finance.expenses.reverse',
  'finance.expenses.reconcile'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'FINANCE_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN ('finance.expenses.view')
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
    ('SOD_EXPENSE_CLAIM_APPROVAL', 'Expense Claim Submitter Cannot Self-Approve Claim', 'finance.expenses.claim_manage', 'finance.expenses.claim_approve'),
    ('SOD_EXPENSE_REIMBURSEMENT_RELEASE', 'Expense Claim Submitter Cannot Self-Reimburse Claim', 'finance.expenses.claim_manage', 'finance.expenses.reimburse'),
    ('SOD_EXPENSE_APPROVER_REIMBURSEMENT', 'Expense Claim Approver Cannot Release Own Approved Reimbursement', 'finance.expenses.claim_approve', 'finance.expenses.reimburse')
) AS pol(code, name, perm_a, perm_b)
WHERE NOT EXISTS (
  SELECT 1 FROM sod_policies sp
  WHERE sp.organization_id = o.id AND sp.code = pol.code
);

-- ---------------------------------------------------------------------------
-- 2. Expense Sequence Counters & Control Settings
-- ---------------------------------------------------------------------------

CREATE TABLE expense_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_expense_sequence_counters_updated_at
  BEFORE UPDATE ON expense_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE expense_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_sequence_counters ON expense_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON expense_sequence_counters TO erp_app_runtime;

CREATE TABLE expense_control_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  expense_clearing_account_id UUID NOT NULL,
  default_expense_account_id UUID NOT NULL,
  tax_receivable_account_id UUID NULL,
  advances_account_id UUID NULL,
  cash_clearing_account_id UUID NOT NULL,
  default_currency CHAR(3) NOT NULL DEFAULT 'PKR',
  require_receipt_above NUMERIC(20, 4) NOT NULL DEFAULT 1000.0000 CHECK (require_receipt_above >= 0),
  auto_post_gl BOOLEAN NOT NULL DEFAULT TRUE,
  block_over_limit BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id),
  FOREIGN KEY (organization_id, expense_clearing_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, default_expense_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_receivable_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, advances_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cash_clearing_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_expense_control_settings_updated_at
  BEFORE UPDATE ON expense_control_settings
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE expense_control_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_control_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_control_settings ON expense_control_settings
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON expense_control_settings TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Cost Centers / Projects & Expense Categories
-- ---------------------------------------------------------------------------

CREATE TABLE expense_cost_centers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  department_id UUID NULL,
  code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  cost_center_type VARCHAR(24) NOT NULL DEFAULT 'COST_CENTER'
    CHECK (cost_center_type IN ('COST_CENTER', 'PROJECT', 'DEPARTMENT')),
  project_code VARCHAR(64) NULL,
  budget_limit NUMERIC(20, 4) NULL CHECK (budget_limit IS NULL OR budget_limit >= 0),
  spent_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (spent_amount >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, code),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_expense_cost_centers_org_active
  ON expense_cost_centers (organization_id, is_active, cost_center_type);

CREATE TRIGGER trg_expense_cost_centers_updated_at
  BEFORE UPDATE ON expense_cost_centers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE expense_cost_centers ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_cost_centers FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_cost_centers ON expense_cost_centers
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON expense_cost_centers TO erp_app_runtime;

CREATE TABLE expense_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  category_type VARCHAR(32) NOT NULL DEFAULT 'OTHER'
    CHECK (category_type IN (
      'TRAVEL', 'MEALS', 'LODGING', 'MILEAGE', 'OFFICE_SUPPLIES',
      'UTILITIES', 'SOFTWARE', 'CORPORATE_CARD', 'OTHER'
    )),
  gl_account_id UUID NOT NULL,
  max_amount_per_item NUMERIC(20, 4) NULL CHECK (max_amount_per_item IS NULL OR max_amount_per_item >= 0),
  max_monthly_amount NUMERIC(20, 4) NULL CHECK (max_monthly_amount IS NULL OR max_monthly_amount >= 0),
  requires_receipt BOOLEAN NOT NULL DEFAULT TRUE,
  mileage_rate_per_km NUMERIC(14, 4) NULL CHECK (mileage_rate_per_km IS NULL OR mileage_rate_per_km >= 0),
  default_tax_rate_pct NUMERIC(6, 2) NOT NULL DEFAULT 0.00 CHECK (default_tax_rate_pct >= 0 AND default_tax_rate_pct <= 100),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, code),
  FOREIGN KEY (organization_id, gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_expense_categories_org_active
  ON expense_categories (organization_id, is_active, category_type);

CREATE TRIGGER trg_expense_categories_updated_at
  BEFORE UPDATE ON expense_categories
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_categories FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_categories ON expense_categories
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON expense_categories TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Employee Advances
-- ---------------------------------------------------------------------------

CREATE TABLE expense_advances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  cost_center_id UUID NULL,
  requester_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  advance_number VARCHAR(64) NOT NULL,
  advance_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  functional_currency CHAR(3) NOT NULL DEFAULT 'PKR',
  exchange_rate NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  amount NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
  settled_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (settled_amount >= 0),
  unapplied_amount NUMERIC(20, 4) NOT NULL CHECK (unapplied_amount >= 0),
  purpose VARCHAR(500) NOT NULL,
  bank_account_id UUID NULL,
  bank_tx_id UUID NULL,
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DISBURSED'
    CHECK (status IN ('DRAFT', 'APPROVED', 'DISBURSED', 'PARTIALLY_SETTLED', 'SETTLED', 'REVERSED')),
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, advance_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cost_center_id)
    REFERENCES expense_cost_centers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bank_tx_id)
    REFERENCES bank_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_expense_advances_org_idemp
  ON expense_advances (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TRIGGER trg_expense_advances_updated_at
  BEFORE UPDATE ON expense_advances
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE expense_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_advances FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_advances ON expense_advances
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON expense_advances TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Expense Claims & Lines (Immutable Once Posted/Reimbursed)
-- ---------------------------------------------------------------------------

CREATE TABLE expense_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  cost_center_id UUID NULL,
  advance_id UUID NULL,
  requester_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  claim_number VARCHAR(64) NOT NULL,
  claim_type VARCHAR(32) NOT NULL DEFAULT 'EMPLOYEE_REIMBURSEMENT'
    CHECK (claim_type IN ('EMPLOYEE_REIMBURSEMENT', 'CORPORATE_EXPENSE', 'MILEAGE', 'ADVANCE_SETTLEMENT')),
  claim_date DATE NOT NULL,
  title VARCHAR(200) NOT NULL,
  project_code VARCHAR(64) NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  functional_currency CHAR(3) NOT NULL DEFAULT 'PKR',
  exchange_rate NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  net_amount NUMERIC(20, 4) NOT NULL CHECK (net_amount >= 0),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL CHECK (total_amount >= 0),
  functional_total_amount NUMERIC(20, 4) NOT NULL CHECK (functional_total_amount >= 0),
  advance_applied_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (advance_applied_amount >= 0),
  reimbursable_amount NUMERIC(20, 4) NOT NULL CHECK (reimbursable_amount >= 0),
  reimbursed_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (reimbursed_amount >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'RETURNED', 'REJECTED', 'APPROVED', 'POSTED', 'REIMBURSED', 'REVERSED')),
  revision_no INTEGER NOT NULL DEFAULT 1 CHECK (revision_no >= 1),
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
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  gl_journal_entry_id UUID NULL,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  reversal_journal_entry_id UUID NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, claim_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cost_center_id)
    REFERENCES expense_cost_centers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, advance_id)
    REFERENCES expense_advances(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_expense_claims_org_idemp
  ON expense_claims (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_expense_claims_org_status_date
  ON expense_claims (organization_id, status, claim_date DESC);

CREATE OR REPLACE FUNCTION app.enforce_expense_claim_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('APPROVED', 'POSTED', 'REIMBURSED', 'REVERSED') THEN
      RAISE EXCEPTION 'Approved or posted expense claim % cannot be deleted; issue a recall or reversal.', OLD.claim_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('APPROVED', 'POSTED', 'REIMBURSED', 'REVERSED') THEN
    IF NEW.claim_number <> OLD.claim_number
       OR NEW.requester_user_id <> OLD.requester_user_id
       OR NEW.currency_code <> OLD.currency_code
       OR NEW.net_amount <> OLD.net_amount
       OR NEW.tax_amount <> OLD.tax_amount
       OR NEW.total_amount <> OLD.total_amount
       OR NEW.functional_total_amount <> OLD.functional_total_amount THEN
      RAISE EXCEPTION 'Approved or posted expense claim % financial figures cannot be edited in place; recall for resubmission or reverse instead.', OLD.claim_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_expense_claims_immutable
  BEFORE UPDATE OR DELETE ON expense_claims
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_expense_claim_immutability();

CREATE TRIGGER trg_expense_claims_updated_at
  BEFORE UPDATE ON expense_claims
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE expense_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_claims FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_claims ON expense_claims
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON expense_claims TO erp_app_runtime;

CREATE TABLE expense_claim_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  claim_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  expense_date DATE NOT NULL,
  category_id UUID NOT NULL,
  cost_center_id UUID NULL,
  gl_account_id UUID NOT NULL,
  description VARCHAR(400) NOT NULL,
  merchant_name VARCHAR(160) NULL,
  is_mileage BOOLEAN NOT NULL DEFAULT FALSE,
  quantity NUMERIC(14, 4) NOT NULL DEFAULT 1.0000 CHECK (quantity > 0),
  unit_price NUMERIC(20, 4) NOT NULL CHECK (unit_price >= 0),
  net_amount NUMERIC(20, 4) NOT NULL CHECK (net_amount >= 0),
  tax_rate_pct NUMERIC(6, 2) NOT NULL DEFAULT 0.00 CHECK (tax_rate_pct >= 0 AND tax_rate_pct <= 100),
  tax_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (tax_amount >= 0),
  total_amount NUMERIC(20, 4) NOT NULL CHECK (total_amount >= 0),
  receipt_document_id UUID NULL,
  receipt_reference VARCHAR(160) NULL,
  project_code VARCHAR(64) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (claim_id, line_number),
  FOREIGN KEY (organization_id, claim_id)
    REFERENCES expense_claims(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, category_id)
    REFERENCES expense_categories(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, cost_center_id)
    REFERENCES expense_cost_centers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, receipt_document_id)
    REFERENCES documents(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_expense_claim_lines_claim
  ON expense_claim_lines (organization_id, claim_id, line_number);

ALTER TABLE expense_claim_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_claim_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_claim_lines ON expense_claim_lines
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON expense_claim_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Expense Reimbursements
-- ---------------------------------------------------------------------------

CREATE TABLE expense_reimbursements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  claim_id UUID NOT NULL,
  requester_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reimbursement_number VARCHAR(64) NOT NULL,
  payment_date DATE NOT NULL,
  payment_method VARCHAR(32) NOT NULL DEFAULT 'BANK_TRANSFER'
    CHECK (payment_method IN ('BANK_TRANSFER', 'CASH', 'CHEQUE', 'PETTY_CASH', 'CORPORATE_CARD_CLEARING')),
  bank_account_id UUID NULL,
  reference_number VARCHAR(128) NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  functional_currency CHAR(3) NOT NULL DEFAULT 'PKR',
  exchange_rate NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (exchange_rate > 0),
  amount NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
  functional_amount NUMERIC(20, 4) NOT NULL CHECK (functional_amount > 0),
  bank_tx_id UUID NULL,
  gl_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'POSTED'
    CHECK (status IN ('POSTED', 'REVERSED')),
  notes TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  reimbursed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reimbursed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, reimbursement_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, claim_id)
    REFERENCES expense_claims(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bank_account_id)
    REFERENCES bank_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, bank_tx_id)
    REFERENCES bank_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_expense_reimbursements_org_idemp
  ON expense_reimbursements (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE OR REPLACE FUNCTION app.enforce_expense_reimbursement_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Expense reimbursement % cannot be deleted; issue a reversal instead.', OLD.reimbursement_number
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'POSTED' AND NEW.status <> 'REVERSED' THEN
    IF NEW.amount <> OLD.amount
       OR NEW.claim_id <> OLD.claim_id
       OR NEW.currency_code <> OLD.currency_code THEN
      RAISE EXCEPTION 'Posted expense reimbursement % figures cannot be altered.', OLD.reimbursement_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_expense_reimbursements_immutable
  BEFORE UPDATE OR DELETE ON expense_reimbursements
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_expense_reimbursement_immutability();

CREATE TRIGGER trg_expense_reimbursements_updated_at
  BEFORE UPDATE ON expense_reimbursements
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE expense_reimbursements ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_reimbursements FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_reimbursements ON expense_reimbursements
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON expense_reimbursements TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. Append-Only Expense Audit Events & Idempotency Ledger
-- ---------------------------------------------------------------------------

CREATE TABLE expense_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('SETTINGS', 'COST_CENTER', 'CATEGORY', 'ADVANCE', 'CLAIM', 'REIMBURSEMENT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_expense_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Expense audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_expense_audit_events_immutable
  BEFORE UPDATE OR DELETE ON expense_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_expense_event_immutability();

ALTER TABLE expense_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_audit_events ON expense_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON expense_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE expense_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE expense_idempotency_records (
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

ALTER TABLE expense_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_expense_idempotency_records ON expense_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON expense_idempotency_records TO erp_app_runtime;
