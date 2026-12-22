-- Phase 36: HR & Employee Records
-- Enforces strict PostgreSQL FORCE ROW LEVEL SECURITY, NUMERIC(20, 4) PKR amounts,
-- separated identity vs employee records, field-level privacy permissions,
-- Maker-Checker SoD (SOD_HR_LIFECYCLE_APPROVAL), and immutable HR audit/lifecycle records.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. HR Permissions, System Roles Backfill & Segregation of Duties
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('hr.employees.basic_view', 'hr', 'employees', 'basic_view', 'View employee directory and non-sensitive org placement fields', FALSE),
  ('hr.employees.personal_view', 'hr', 'employees', 'personal_view', 'View sensitive personal details and emergency contacts', TRUE),
  ('hr.employees.compensation_view', 'hr', 'employees', 'compensation_view', 'View employee contracts and salary compensation records', TRUE),
  ('hr.employees.bank_view', 'hr', 'employees', 'bank_view', 'View employee bank account and IBAN settlement details', TRUE),
  ('hr.employees.document_view', 'hr', 'employees', 'document_view', 'View linked HR employee documents and expiry records', TRUE),
  ('hr.employees.manage', 'hr', 'employees', 'manage', 'Create, edit, archive, and restore positions, skills, and employee profiles', FALSE),
  ('hr.employees.lifecycle_manage', 'hr', 'employees', 'lifecycle_manage', 'Submit employment lifecycle events and compensation changes', FALSE),
  ('hr.employees.lifecycle_approve', 'hr', 'employees', 'lifecycle_approve', 'Approve employment lifecycle events and apply personnel changes (SoD)', TRUE),
  ('hr.employees.export', 'hr', 'employees', 'export', 'Export permission-filtered HR headcount and directory CSV reports', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Provision HR_MANAGER system role for existing organizations
INSERT INTO roles (organization_id, code, name, description, is_system)
SELECT o.id, 'HR_MANAGER', 'HR Manager', 'Manages employee records, positions, sensitive PII, compensation, and lifecycle approvals.', TRUE
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- Grant all HR permissions to OWNER, ORG_ADMIN, HR_MANAGER
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code LIKE 'hr.employees.%'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'HR_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Grant Finance Manager directory + compensation + bank views for payroll/expense coordination
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'hr.employees.basic_view',
  'hr.employees.compensation_view',
  'hr.employees.bank_view'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Grant basic directory view only to VIEWER (strict masking of PII/bank/compensation/docs)
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code = 'hr.employees.basic_view'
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
  'SOD_HR_LIFECYCLE_APPROVAL',
  'HR Lifecycle Submitter Cannot Self-Approve Change',
  'hr.employees.lifecycle_manage',
  'hr.employees.lifecycle_approve',
  TRUE,
  'BLOCK'
FROM organizations o
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. HR Sequence Counters & Positions / Skills Catalogs
-- ---------------------------------------------------------------------------

CREATE TABLE hr_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_hr_sequence_counters_updated_at
  BEFORE UPDATE ON hr_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_sequence_counters ON hr_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_sequence_counters TO erp_app_runtime;

CREATE TABLE hr_positions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  department_id UUID NULL,
  position_code VARCHAR(48) NOT NULL,
  title VARCHAR(160) NOT NULL,
  job_grade VARCHAR(48) NULL,
  employment_category VARCHAR(32) NOT NULL DEFAULT 'STAFF'
    CHECK (employment_category IN ('EXECUTIVE', 'MANAGEMENT', 'STAFF', 'TECHNICAL', 'OPERATIONS', 'CONTRACTOR')),
  headcount_limit INTEGER NULL CHECK (headcount_limit IS NULL OR headcount_limit >= 1),
  description TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, position_code),
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_hr_positions_org_status
  ON hr_positions (organization_id, status, department_id);

CREATE TRIGGER trg_hr_positions_updated_at
  BEFORE UPDATE ON hr_positions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_positions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_positions ON hr_positions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_positions TO erp_app_runtime;

CREATE TABLE hr_skills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  skill_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(80) NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, skill_code)
);

ALTER TABLE hr_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_skills FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_skills ON hr_skills
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_skills TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Employees Master Profile (Separated from auth users)
-- ---------------------------------------------------------------------------

CREATE TABLE employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  department_id UUID NULL,
  position_id UUID NULL,
  manager_employee_id UUID NULL,
  employee_code VARCHAR(48) NOT NULL,
  full_name VARCHAR(200) NOT NULL,
  preferred_name VARCHAR(120) NULL,
  work_email VARCHAR(255) NULL,
  work_phone VARCHAR(48) NULL,
  employment_type VARCHAR(24) NOT NULL DEFAULT 'FULL_TIME'
    CHECK (employment_type IN ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT')),
  employment_status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (employment_status IN ('ONBOARDING', 'PROBATION', 'ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'TERMINATED', 'ARCHIVED')),
  hire_date DATE NOT NULL,
  probation_end_date DATE NULL,
  termination_date DATE NULL,
  -- Sensitive Personal PII (hr.employees.personal_view)
  date_of_birth DATE NULL,
  national_id_number VARCHAR(64) NULL,
  gender VARCHAR(32) NULL,
  marital_status VARCHAR(32) NULL,
  personal_email VARCHAR(255) NULL,
  personal_phone VARCHAR(48) NULL,
  home_address TEXT NULL,
  -- Sensitive Bank Settlement Details (hr.employees.bank_view)
  bank_name VARCHAR(160) NULL,
  bank_account_title VARCHAR(160) NULL,
  bank_account_number VARCHAR(64) NULL,
  bank_iban VARCHAR(64) NULL,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  archived_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, employee_code),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, position_id)
    REFERENCES hr_positions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, manager_employee_id)
    REFERENCES employees(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_employees_org_user_unique
  ON employees (organization_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX idx_employees_org_status_dept
  ON employees (organization_id, employment_status, department_id, is_archived);

CREATE TRIGGER trg_employees_updated_at
  BEFORE UPDATE ON employees
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_employees ON employees
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON employees TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Emergency Contacts, Contracts & Compensation, Skills & Documents
-- ---------------------------------------------------------------------------

CREATE TABLE employee_emergency_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  contact_name VARCHAR(160) NOT NULL,
  relationship VARCHAR(80) NOT NULL,
  phone VARCHAR(48) NOT NULL,
  alternate_phone VARCHAR(48) NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE
);

ALTER TABLE employee_emergency_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_emergency_contacts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_emp_emergency_contacts ON employee_emergency_contacts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON employee_emergency_contacts TO erp_app_runtime;

CREATE TABLE employee_contracts_compensations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  contract_number VARCHAR(64) NOT NULL,
  contract_type VARCHAR(32) NOT NULL DEFAULT 'PERMANENT'
    CHECK (contract_type IN ('PERMANENT', 'FIXED_TERM', 'PROBATION', 'CONSULTANCY', 'INTERNSHIP')),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  base_salary NUMERIC(20, 4) NOT NULL CHECK (base_salary >= 0),
  allowances_amount NUMERIC(20, 4) NOT NULL DEFAULT 0.0000 CHECK (allowances_amount >= 0),
  pay_frequency VARCHAR(24) NOT NULL DEFAULT 'MONTHLY'
    CHECK (pay_frequency IN ('MONTHLY', 'BIWEEKLY', 'WEEKLY', 'HOURLY')),
  effective_from DATE NOT NULL,
  effective_to DATE NULL CHECK (effective_to IS NULL OR effective_to >= effective_from),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'TERMINATED')),
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, contract_number),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_emp_contracts_lookup
  ON employee_contracts_compensations (organization_id, employee_id, status, effective_from DESC);

ALTER TABLE employee_contracts_compensations ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_contracts_compensations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_emp_contracts ON employee_contracts_compensations
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON employee_contracts_compensations TO erp_app_runtime;

CREATE TABLE employee_skills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  skill_id UUID NOT NULL,
  proficiency_level VARCHAR(24) NOT NULL DEFAULT 'INTERMEDIATE'
    CHECK (proficiency_level IN ('BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT')),
  certified_date DATE NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, skill_id),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, skill_id)
    REFERENCES hr_skills(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE employee_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_skills FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_emp_skills ON employee_skills
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON employee_skills TO erp_app_runtime;

CREATE TABLE employee_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  document_id UUID NOT NULL,
  document_category VARCHAR(32) NOT NULL DEFAULT 'OTHER'
    CHECK (document_category IN ('CONTRACT', 'ID_PROOF', 'TAX_FORM', 'CERTIFICATION', 'POLICY_ACK', 'OTHER')),
  expiry_date DATE NULL,
  notes TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, document_id)
    REFERENCES documents(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE employee_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_documents FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_emp_documents ON employee_documents
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, DELETE ON employee_documents TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Governed Employee Lifecycle Events (With Immutability Guard)
-- ---------------------------------------------------------------------------

CREATE TABLE employee_lifecycle_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  event_number VARCHAR(64) NOT NULL,
  event_type VARCHAR(32) NOT NULL
    CHECK (event_type IN ('HIRE', 'PROBATION_CONFIRM', 'TRANSFER', 'PROMOTION', 'COMPENSATION_CHANGE', 'LEAVE_STATUS', 'SUSPENSION', 'TERMINATION', 'REHIRE')),
  effective_date DATE NOT NULL,
  target_department_id UUID NULL,
  target_position_id UUID NULL,
  target_manager_employee_id UUID NULL,
  target_employment_status VARCHAR(24) NULL
    CHECK (target_employment_status IS NULL OR target_employment_status IN ('ONBOARDING', 'PROBATION', 'ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'TERMINATED')),
  new_base_salary NUMERIC(20, 4) NULL CHECK (new_base_salary IS NULL OR new_base_salary >= 0),
  new_allowances_amount NUMERIC(20, 4) NULL CHECK (new_allowances_amount IS NULL OR new_allowances_amount >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'PKR',
  reason TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'APPLIED', 'REJECTED')),
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  applied_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, event_number),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, target_department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, target_position_id)
    REFERENCES hr_positions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, target_manager_employee_id)
    REFERENCES employees(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_emp_lifecycle_org_emp
  ON employee_lifecycle_events (organization_id, employee_id, effective_date DESC);

CREATE OR REPLACE FUNCTION app.enforce_hr_lifecycle_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'APPLIED' THEN
      RAISE EXCEPTION 'Applied HR lifecycle event % cannot be deleted.', OLD.event_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'APPLIED' THEN
    RAISE EXCEPTION 'Applied HR lifecycle event % is immutable; submit a new amendment event.', OLD.event_number
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_hr_lifecycle_immutable
  BEFORE UPDATE OR DELETE ON employee_lifecycle_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_hr_lifecycle_immutability();

CREATE TRIGGER trg_hr_lifecycle_updated_at
  BEFORE UPDATE ON employee_lifecycle_events
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE employee_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_lifecycle_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_emp_lifecycle_events ON employee_lifecycle_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON employee_lifecycle_events TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. Append-Only HR Audit Events & Idempotency Records
-- ---------------------------------------------------------------------------

CREATE TABLE hr_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('POSITION', 'SKILL', 'EMPLOYEE', 'CONTRACT', 'LIFECYCLE_EVENT', 'DOCUMENT', 'REPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_hr_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'HR audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_hr_audit_events_immutable
  BEFORE UPDATE OR DELETE ON hr_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_hr_event_immutability();

ALTER TABLE hr_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_audit_events ON hr_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON hr_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE hr_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE hr_idempotency_records (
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

ALTER TABLE hr_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_idempotency_records ON hr_idempotency_records
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON hr_idempotency_records TO erp_app_runtime;

COMMIT;
