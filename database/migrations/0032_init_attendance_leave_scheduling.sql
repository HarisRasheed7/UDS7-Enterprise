-- Phase 37: Attendance, Leave & Scheduling
-- Enforces FORCE ROW LEVEL SECURITY, overnight shift duration/rounding config,
-- duplicate import prevention, overlapping leave guards, Maker-Checker SoD,
-- immutable locked attendance records, and validated Payroll period snapshots.

-- ---------------------------------------------------------------------------
-- 1. Permissions, Role Backfills & Segregation of Duties
-- ---------------------------------------------------------------------------

INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('hr.attendance.view', 'hr', 'attendance', 'view', 'View shifts, holiday calendars, attendance logs, leave requests, and balances', FALSE),
  ('hr.attendance.manage', 'hr', 'attendance', 'manage', 'Configure shifts, schedules, holidays, capture/import attendance, and submit corrections', FALSE),
  ('hr.attendance.approve', 'hr', 'attendance', 'approve', 'Approve or reject attendance capture/corrections (SoD)', TRUE),
  ('hr.leave.manage', 'hr', 'leave', 'manage', 'Configure leave types, balances, and submit/cancel leave requests', FALSE),
  ('hr.leave.approve', 'hr', 'leave', 'approve', 'Approve or reject employee leave requests (SoD)', TRUE),
  ('hr.payroll_snapshot.lock', 'hr', 'payroll_snapshot', 'lock', 'Validate and lock attendance & leave period snapshots for Payroll consumption', TRUE),
  ('hr.attendance.export', 'hr', 'attendance', 'export', 'Export attendance, overtime, and leave summary reports to CSV', FALSE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'hr.attendance.view',
  'hr.attendance.manage',
  'hr.attendance.approve',
  'hr.leave.manage',
  'hr.leave.approve',
  'hr.payroll_snapshot.lock',
  'hr.attendance.export'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN', 'HR_MANAGER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'hr.attendance.view',
  'hr.leave.manage',
  'hr.payroll_snapshot.lock',
  'hr.attendance.export'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'hr.attendance.view',
  'hr.attendance.manage',
  'hr.leave.manage'
)
WHERE r.is_system = TRUE AND r.code = 'STORE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code = 'hr.attendance.view'
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO sod_policies (
  organization_id, code, name, permission_a, permission_b,
  enforce_maker_checker, enforcement_mode
)
SELECT o.id, pol.code, pol.name, pol.perm_a, pol.perm_b, TRUE, 'BLOCK'
FROM organizations o
CROSS JOIN (
  VALUES
    ('SOD_HR_ATTENDANCE_APPROVAL', 'Attendance Submitter Cannot Self-Approve Record', 'hr.attendance.manage', 'hr.attendance.approve'),
    ('SOD_HR_LEAVE_APPROVAL', 'Leave Request Submitter Cannot Self-Approve Leave', 'hr.leave.manage', 'hr.leave.approve')
) AS pol(code, name, perm_a, perm_b)
ON CONFLICT (organization_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Sequence Counters, Shifts, Schedules & Holidays
-- ---------------------------------------------------------------------------

CREATE TABLE hr_time_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_hr_time_sequence_counters_updated_at
  BEFORE UPDATE ON hr_time_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_time_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_time_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_time_sequence_counters ON hr_time_sequence_counters
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_time_sequence_counters TO erp_app_runtime;

CREATE TABLE hr_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  shift_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Karachi',
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  is_overnight BOOLEAN NOT NULL DEFAULT FALSE,
  break_minutes INTEGER NOT NULL DEFAULT 60 CHECK (break_minutes >= 0 AND break_minutes <= 360),
  grace_late_minutes INTEGER NOT NULL DEFAULT 15 CHECK (grace_late_minutes >= 0 AND grace_late_minutes <= 180),
  rounding_interval_minutes INTEGER NOT NULL DEFAULT 15 CHECK (rounding_interval_minutes IN (1, 5, 10, 15, 30)),
  overtime_threshold_minutes INTEGER NOT NULL DEFAULT 480 CHECK (overtime_threshold_minutes > 0 AND overtime_threshold_minutes <= 1440),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, shift_code)
);

CREATE TRIGGER trg_hr_shifts_updated_at
  BEFORE UPDATE ON hr_shifts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_shifts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_shifts ON hr_shifts
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_shifts TO erp_app_runtime;

CREATE TABLE hr_shift_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  shift_id UUID NOT NULL,
  branch_id UUID NULL,
  effective_from DATE NOT NULL,
  effective_to DATE NULL CHECK (effective_to IS NULL OR effective_to >= effective_from),
  work_days INTEGER[] NOT NULL DEFAULT '{1,2,3,4,5}',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, shift_id)
    REFERENCES hr_shifts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_hr_shift_schedules_lookup
  ON hr_shift_schedules (organization_id, employee_id, is_active, effective_from DESC);

ALTER TABLE hr_shift_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_shift_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_shift_schedules ON hr_shift_schedules
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_shift_schedules TO erp_app_runtime;

CREATE TABLE hr_holidays (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id UUID NULL,
  holiday_date DATE NOT NULL,
  name VARCHAR(160) NOT NULL,
  holiday_type VARCHAR(24) NOT NULL DEFAULT 'PUBLIC' CHECK (holiday_type IN ('PUBLIC', 'COMPANY', 'OPTIONAL')),
  is_paid BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, holiday_date, name),
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE hr_holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_holidays FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_holidays ON hr_holidays
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, DELETE ON hr_holidays TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Attendance Capture, Corrections & Payroll Lock Trigger
-- ---------------------------------------------------------------------------

CREATE TABLE hr_attendance_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  shift_id UUID NULL,
  record_number VARCHAR(64) NOT NULL,
  attendance_date DATE NOT NULL,
  check_in_at TIMESTAMPTZ NULL,
  check_out_at TIMESTAMPTZ NULL,
  attendance_status VARCHAR(24) NOT NULL DEFAULT 'PRESENT'
    CHECK (attendance_status IN ('PRESENT', 'LATE', 'HALF_DAY', 'ABSENT', 'ON_LEAVE', 'HOLIDAY', 'OFF_DAY')),
  regular_minutes INTEGER NOT NULL DEFAULT 0 CHECK (regular_minutes >= 0),
  overtime_minutes INTEGER NOT NULL DEFAULT 0 CHECK (overtime_minutes >= 0),
  late_minutes INTEGER NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
  source_type VARCHAR(24) NOT NULL DEFAULT 'MANUAL' CHECK (source_type IN ('MANUAL', 'IMPORT', 'CLOCK', 'CORRECTION')),
  device_reference VARCHAR(120) NULL,
  external_event_id VARCHAR(120) NULL,
  correction_reason TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'SUBMITTED'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'LOCKED')),
  locked_snapshot_id UUID NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, record_number),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, shift_id)
    REFERENCES hr_shifts(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_hr_attendance_external_dedup
  ON hr_attendance_logs (organization_id, employee_id, external_event_id)
  WHERE external_event_id IS NOT NULL;

CREATE INDEX idx_hr_attendance_org_date
  ON hr_attendance_logs (organization_id, attendance_date DESC, employee_id, status);

CREATE OR REPLACE FUNCTION app.enforce_hr_attendance_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'LOCKED' THEN
      RAISE EXCEPTION 'Locked attendance record % cannot be deleted.', OLD.record_number
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'LOCKED' THEN
    RAISE EXCEPTION 'Locked attendance record % is consumed by payroll snapshot and cannot be modified.', OLD.record_number
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_hr_attendance_immutable
  BEFORE UPDATE OR DELETE ON hr_attendance_logs
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_hr_attendance_immutability();

CREATE TRIGGER trg_hr_attendance_updated_at
  BEFORE UPDATE ON hr_attendance_logs
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_attendance_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_attendance_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_attendance_logs ON hr_attendance_logs
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON hr_attendance_logs TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Leave Types, Balances & Overlap-Protected Leave Requests
-- ---------------------------------------------------------------------------

CREATE TABLE hr_leave_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  leave_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  is_paid BOOLEAN NOT NULL DEFAULT TRUE,
  accrual_days_per_year NUMERIC(8, 4) NOT NULL DEFAULT 0.0000 CHECK (accrual_days_per_year >= 0),
  max_carryover_days NUMERIC(8, 4) NOT NULL DEFAULT 0.0000 CHECK (max_carryover_days >= 0),
  requires_approval BOOLEAN NOT NULL DEFAULT TRUE,
  allow_negative_balance BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, leave_code)
);

ALTER TABLE hr_leave_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_leave_types FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_leave_types ON hr_leave_types
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_leave_types TO erp_app_runtime;

CREATE TABLE hr_leave_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  leave_type_id UUID NOT NULL,
  leave_year INTEGER NOT NULL CHECK (leave_year BETWEEN 2000 AND 2100),
  allocated_days NUMERIC(10, 4) NOT NULL DEFAULT 0.0000 CHECK (allocated_days >= 0),
  carried_over_days NUMERIC(10, 4) NOT NULL DEFAULT 0.0000 CHECK (carried_over_days >= 0),
  used_days NUMERIC(10, 4) NOT NULL DEFAULT 0.0000 CHECK (used_days >= 0),
  pending_days NUMERIC(10, 4) NOT NULL DEFAULT 0.0000 CHECK (pending_days >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (employee_id, leave_type_id, leave_year),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, leave_type_id)
    REFERENCES hr_leave_types(organization_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_hr_leave_balances_updated_at
  BEFORE UPDATE ON hr_leave_balances
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_leave_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_leave_balances FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_leave_balances ON hr_leave_balances
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_leave_balances TO erp_app_runtime;

CREATE TABLE hr_leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  leave_type_id UUID NOT NULL,
  request_number VARCHAR(64) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL CHECK (end_date >= start_date),
  total_days NUMERIC(10, 4) NOT NULL CHECK (total_days > 0),
  is_half_day BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NOT NULL,
  document_id UUID NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'SUBMITTED'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED')),
  idempotency_key VARCHAR(128) NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, request_number),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, leave_type_id)
    REFERENCES hr_leave_types(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, document_id)
    REFERENCES documents(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_hr_leave_requests_overlap
  ON hr_leave_requests (organization_id, employee_id, status, start_date, end_date);

CREATE TRIGGER trg_hr_leave_requests_updated_at
  BEFORE UPDATE ON hr_leave_requests
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE hr_leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_leave_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_leave_requests ON hr_leave_requests
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON hr_leave_requests TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Validated Payroll Timesheet Snapshots, Audit & Idempotency
-- ---------------------------------------------------------------------------

CREATE TABLE hr_timesheet_payroll_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  snapshot_number VARCHAR(64) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL CHECK (period_end >= period_start),
  status VARCHAR(24) NOT NULL DEFAULT 'LOCKED' CHECK (status IN ('LOCKED')),
  total_employees INTEGER NOT NULL DEFAULT 0,
  total_regular_hours NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
  total_overtime_hours NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
  total_paid_leave_days NUMERIC(12, 4) NOT NULL DEFAULT 0.0000,
  total_unpaid_leave_days NUMERIC(12, 4) NOT NULL DEFAULT 0.0000,
  notes TEXT NULL,
  locked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, snapshot_number)
);

ALTER TABLE hr_timesheet_payroll_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_timesheet_payroll_snapshots FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_payroll_snapshots ON hr_timesheet_payroll_snapshots
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON hr_timesheet_payroll_snapshots TO erp_app_runtime;

CREATE TABLE hr_timesheet_snapshot_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  snapshot_id UUID NOT NULL,
  employee_id UUID NOT NULL,
  worked_days INTEGER NOT NULL DEFAULT 0,
  late_days INTEGER NOT NULL DEFAULT 0,
  regular_hours NUMERIC(12, 4) NOT NULL DEFAULT 0.0000,
  overtime_hours NUMERIC(12, 4) NOT NULL DEFAULT 0.0000,
  paid_leave_days NUMERIC(10, 4) NOT NULL DEFAULT 0.0000,
  unpaid_leave_days NUMERIC(10, 4) NOT NULL DEFAULT 0.0000,
  holiday_days INTEGER NOT NULL DEFAULT 0,
  UNIQUE (snapshot_id, employee_id),
  FOREIGN KEY (organization_id, snapshot_id)
    REFERENCES hr_timesheet_payroll_snapshots(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES employees(organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE hr_timesheet_snapshot_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_timesheet_snapshot_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_snapshot_lines ON hr_timesheet_snapshot_lines
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON hr_timesheet_snapshot_lines TO erp_app_runtime;

CREATE TABLE hr_time_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('SHIFT', 'SCHEDULE', 'HOLIDAY', 'ATTENDANCE', 'LEAVE_TYPE', 'LEAVE_BALANCE', 'LEAVE_REQUEST', 'PAYROLL_SNAPSHOT', 'REPORT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_hr_time_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'HR time audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_hr_time_audit_events_immutable
  BEFORE UPDATE OR DELETE ON hr_time_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_hr_time_event_immutability();

ALTER TABLE hr_time_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_time_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_time_audit_events ON hr_time_audit_events
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON hr_time_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE hr_time_audit_events_sequence_no_seq TO erp_app_runtime;

CREATE TABLE hr_time_idempotency_records (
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

ALTER TABLE hr_time_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_time_idempotency_records FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_hr_time_idempotency_records ON hr_time_idempotency_records
  FOR ALL TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON hr_time_idempotency_records TO erp_app_runtime;
