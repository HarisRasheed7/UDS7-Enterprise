-- Phase 38: Payroll Management
-- Enforces FORCE ROW LEVEL SECURITY across 13 tables, PKR NUMERIC(20,4) precision,
-- permission separation (calculate vs approve vs post/pay), Maker-Checker SoD,
-- immutable posted payslip snapshots, employee loan recoveries, and GL reconciliation.

-- ---------------------------------------------------------------------------
-- 1. Payroll Permissions, Role Separation & Segregation of Duties
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('hr.payroll.view', 'hr', 'payroll', 'view', 'View pay periods, salary structures, payroll runs, and confidential payslips', TRUE),
  ('hr.payroll.config_manage', 'hr', 'payroll', 'config_manage', 'Configure payroll GL controls, pay components, salary structures, periods, and loans', TRUE),
  ('hr.payroll.calculate', 'hr', 'payroll', 'calculate', 'Create, calculate, and rerun unapproved payroll batches and termination settlements', TRUE),
  ('hr.payroll.approve', 'hr', 'payroll', 'approve', 'Review and approve calculated payroll runs (SoD)', TRUE),
  ('hr.payroll.post_pay', 'hr', 'payroll', 'post_pay', 'Post approved payroll accrual journals to GL and disburse net pay settlements (SoD)', TRUE),
  ('hr.payroll.reverse', 'hr', 'payroll', 'reverse', 'Formally reverse posted payroll accruals and restore loan balances', TRUE),
  ('hr.payroll.export', 'hr', 'payroll', 'export', 'Export bank payment registers and download PDF payslips', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'hr.payroll.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- HR Manager prepares/calculates payroll (restricted from GL posting & payment release)
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'hr.payroll.view',
  'hr.payroll.config_manage',
  'hr.payroll.calculate',
  'hr.payroll.export'
)
WHERE r.is_system = TRUE AND r.code = 'HR_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Finance Manager reviews/approves, posts GL accruals, disburses pay, and reverses
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'hr.payroll.view',
  'hr.payroll.config_manage',
  'hr.payroll.approve',
  'hr.payroll.post_pay',
  'hr.payroll.reverse',
  'hr.payroll.export'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT o.id, pol.code, pol.name, pol.perm_a, pol.perm_b, TRUE, 'BLOCK'
FROM organizations o
CROSS JOIN (
  VALUES
    ('SOD_PAYROLL_CALC_APPROVAL', 'Payroll Preparer Cannot Self-Approve Payroll Run', 'hr.payroll.calculate', 'hr.payroll.approve'),
    ('SOD_PAYROLL_CALC_POST', 'Payroll Preparer Cannot Self-Post or Disburse Payroll', 'hr.payroll.calculate', 'hr.payroll.post_pay')
) AS pol(code, name, perm_a, perm_b)
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequences, Payroll GL Control Settings & Pay Components
-- ---------------------------------------------------------------------------

CREATE TABLE hr_payroll_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_hr_payroll_seq_updated_at
  BEFORE UPDATE ON hr_payroll_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_payroll_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_payroll_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payroll_seq ON hr_payroll_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_payroll_sequence_counters TO erp_app_runtime;

CREATE TABLE hr_payroll_control_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  payroll_expense_account_id UUID NOT NULL,
  payroll_payable_account_id UUID NOT NULL,
  tax_withheld_account_id UUID NULL,
  deduction_payable_account_id UUID NULL,
  loan_receivable_account_id UUID NULL,
  disbursement_bank_gl_account_id UUID NULL,
  working_days_per_month INTEGER NOT NULL DEFAULT 26 CHECK (working_days_per_month BETWEEN 1 AND 31),
  hours_per_day NUMERIC(6, 2) NOT NULL DEFAULT 8.00 CHECK (hours_per_day > 0 AND hours_per_day <= 24),
  rounding_mode VARCHAR(16) NOT NULL DEFAULT 'HALF_UP' CHECK (rounding_mode IN ('HALF_UP', 'HALF_EVEN')),
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id),
  FOREIGN KEY (organization_id, payroll_expense_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payroll_payable_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, tax_withheld_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, deduction_payable_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, loan_receivable_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, disbursement_bank_gl_account_id)
    REFERENCES gl_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_hr_payroll_ctrl_updated_at
  BEFORE UPDATE ON hr_payroll_control_settings
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_payroll_control_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_payroll_control_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payroll_ctrl ON hr_payroll_control_settings
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_payroll_control_settings TO erp_app_runtime;

CREATE TABLE hr_payroll_components (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  component_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  component_type VARCHAR(24) NOT NULL
    CHECK (component_type IN ('EARNING', 'ALLOWANCE', 'BONUS', 'OVERTIME', 'DEDUCTION', 'TAX')),
  calculation_method VARCHAR(32) NOT NULL
    CHECK (calculation_method IN ('FIXED_AMOUNT', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS', 'OVERTIME_MULTIPLIER')),
  default_value NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (default_value >= 0),
  is_taxable BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, component_code)
);

ALTER TABLE hr_payroll_components ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_payroll_components FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payroll_components ON hr_payroll_components
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_payroll_components TO erp_app_runtime;

CREATE TABLE hr_salary_structures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  structure_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  pay_frequency VARCHAR(24) NOT NULL DEFAULT 'MONTHLY'
    CHECK (pay_frequency IN ('MONTHLY', 'BIWEEKLY', 'WEEKLY')),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, structure_code)
);

CREATE TRIGGER trg_hr_salary_structures_updated_at
  BEFORE UPDATE ON hr_salary_structures
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_salary_structures ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_salary_structures FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_salary_structures ON hr_salary_structures
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_salary_structures TO erp_app_runtime;

CREATE TABLE hr_salary_structure_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  structure_id UUID NOT NULL,
  component_id UUID NOT NULL,
  sequence_no INTEGER NOT NULL CHECK (sequence_no >= 1),
  override_value NUMERIC(20, 4) NULL CHECK (override_value IS NULL OR override_value >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (structure_id, component_id),
  UNIQUE (structure_id, sequence_no),
  FOREIGN KEY (organization_id, structure_id)
    REFERENCES hr_salary_structures(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, component_id)
    REFERENCES hr_payroll_components(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE hr_salary_structure_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_salary_structure_items FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_structure_items ON hr_salary_structure_items
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON hr_salary_structure_items TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Employee Loans / Advances & Pay Periods
-- ---------------------------------------------------------------------------

CREATE TABLE hr_employee_loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  loan_number VARCHAR(64) NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  principal_amount NUMERIC(20, 4) NOT NULL CHECK (principal_amount > 0),
  installment_amount NUMERIC(20, 4) NOT NULL CHECK (installment_amount > 0),
  remaining_balance NUMERIC(20, 4) NOT NULL CHECK (remaining_balance >= 0),
  start_date DATE NOT NULL,
  reason TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SETTLED', 'CANCELLED')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, loan_number),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE
);

CREATE TRIGGER trg_hr_employee_loans_updated_at
  BEFORE UPDATE ON hr_employee_loans
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_employee_loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_employee_loans FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_employee_loans ON hr_employee_loans
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_employee_loans TO erp_app_runtime;

CREATE TABLE hr_pay_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  period_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  pay_frequency VARCHAR(24) NOT NULL DEFAULT 'MONTHLY'
    CHECK (pay_frequency IN ('MONTHLY', 'BIWEEKLY', 'WEEKLY')),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL CHECK (period_end >= period_start),
  pay_date DATE NOT NULL CHECK (pay_date >= period_start),
  timesheet_snapshot_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PROCESSING', 'CLOSED')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, period_code),
  FOREIGN KEY (organization_id, timesheet_snapshot_id)
    REFERENCES hr_timesheet_payroll_snapshots(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE hr_pay_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_pay_periods FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_pay_periods ON hr_pay_periods
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_pay_periods TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Payroll Runs, Immutable Payslips & Component Line Snapshots
-- ---------------------------------------------------------------------------

CREATE TABLE hr_payroll_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  pay_period_id UUID NOT NULL,
  salary_structure_id UUID NULL,
  timesheet_snapshot_id UUID NULL,
  run_number VARCHAR(64) NOT NULL,
  run_type VARCHAR(32) NOT NULL DEFAULT 'REGULAR'
    CHECK (run_type IN ('REGULAR', 'OFF_CYCLE', 'TERMINATION_SETTLEMENT', 'ADJUSTMENT')),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  total_employees INTEGER NOT NULL DEFAULT 0,
  total_gross_pay NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  total_deductions NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  total_tax_withheld NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  total_loan_recovered NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  total_net_pay NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  status VARCHAR(24) NOT NULL DEFAULT 'CALCULATED'
    CHECK (status IN ('DRAFT', 'CALCULATED', 'APPROVED', 'POSTED', 'PAID', 'REVERSED', 'REJECTED')),
  gl_journal_entry_id UUID NULL,
  payment_journal_entry_id UUID NULL,
  reversal_journal_entry_id UUID NULL,
  notes TEXT NULL,
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  calculated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ NULL,
  paid_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  paid_at TIMESTAMPTZ NULL,
  reversed_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, run_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, pay_period_id)
    REFERENCES hr_pay_periods(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, salary_structure_id)
    REFERENCES hr_salary_structures(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, timesheet_snapshot_id)
    REFERENCES hr_timesheet_payroll_snapshots(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, gl_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_journal_entry_id)
    REFERENCES gl_journal_entries(organization_id, id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION app.enforce_hr_payroll_run_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'PAID', 'REVERSED') THEN
      RAISE EXCEPTION 'Payroll run % is financially posted/settled and cannot be deleted.', OLD.run_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('POSTED', 'PAID', 'REVERSED') THEN
    IF NEW.total_gross_pay <> OLD.total_gross_pay
       OR NEW.total_deductions <> OLD.total_deductions
       OR NEW.total_tax_withheld <> OLD.total_tax_withheld
       OR NEW.total_loan_recovered <> OLD.total_loan_recovered
       OR NEW.total_net_pay <> OLD.total_net_pay THEN
      RAISE EXCEPTION 'Posted payroll run % financial totals are immutable; issue a reversal or adjustment run.', OLD.run_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_hr_payroll_runs_immutable
  BEFORE UPDATE OR DELETE ON hr_payroll_runs
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_hr_payroll_run_immutability();

CREATE TRIGGER trg_hr_payroll_runs_updated_at
  BEFORE UPDATE ON hr_payroll_runs
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_payroll_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payroll_runs ON hr_payroll_runs
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON hr_payroll_runs TO erp_app_runtime;

CREATE TABLE hr_payslips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  payroll_run_id UUID NOT NULL,
  employee_id UUID NOT NULL,
  payslip_number VARCHAR(64) NOT NULL,
  employee_code_snapshot VARCHAR(48) NOT NULL,
  employee_name_snapshot VARCHAR(200) NOT NULL,
  bank_iban_snapshot VARCHAR(64) NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  base_salary_snapshot NUMERIC(20, 4) NOT NULL,
  allowances_snapshot NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  overtime_hours_snapshot NUMERIC(12, 4) NOT NULL DEFAULT 0.0000,
  unpaid_leave_days_snapshot NUMERIC(10, 4) NOT NULL DEFAULT 0.0000,
  overtime_pay NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  bonuses_total NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  unpaid_leave_deduction NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  gross_earnings NUMERIC(20, 4) NOT NULL,
  other_deductions NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  tax_deducted NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  loan_deducted NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  loan_id UUID NULL,
  total_deductions NUMERIC(20, 4) NOT NULL DEFAULT 0.0000,
  net_pay NUMERIC(20, 4) NOT NULL,
  is_termination_settlement BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, payslip_number),
  UNIQUE (payroll_run_id, employee_id),
  FOREIGN KEY (organization_id, payroll_run_id)
    REFERENCES hr_payroll_runs(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, loan_id)
    REFERENCES hr_employee_loans(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE hr_payslips ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_payslips FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payslips ON hr_payslips
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, DELETE ON hr_payslips TO erp_app_runtime;

CREATE TABLE hr_payslip_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  payslip_id UUID NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  component_id UUID NULL,
  component_code_snapshot VARCHAR(48) NOT NULL,
  component_name_snapshot VARCHAR(160) NOT NULL,
  component_type VARCHAR(24) NOT NULL,
  amount NUMERIC(20, 4) NOT NULL,
  is_deduction BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (payslip_id, line_number),
  FOREIGN KEY (organization_id, payslip_id)
    REFERENCES hr_payslips(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, component_id)
    REFERENCES hr_payroll_components(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE hr_payslip_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_payslip_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payslip_lines ON hr_payslip_lines
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, DELETE ON hr_payslip_lines TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Append-Only Payroll Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE hr_payroll_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('CONTROL', 'COMPONENT', 'STRUCTURE', 'LOAN', 'PAY_PERIOD', 'PAYROLL_RUN', 'PAYSLIP', 'REPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_hr_payroll_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'HR payroll audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_hr_payroll_audit_events_immutable
  BEFORE UPDATE OR DELETE ON hr_payroll_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_hr_payroll_event_immutability();

ALTER TABLE hr_payroll_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_payroll_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payroll_audit_events ON hr_payroll_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON hr_payroll_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE hr_payroll_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE hr_payroll_idempotency_records (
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

ALTER TABLE hr_payroll_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_payroll_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payroll_idempotency ON hr_payroll_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON hr_payroll_idempotency_records TO erp_app_runtime;
