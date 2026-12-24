'use strict';

const { toDateOnly } = require('./payrollCommon.repository');

function mapControlSettings(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    currencyCode: r.currency_code,
    payrollExpenseAccountId: r.payroll_expense_account_id,
    payrollPayableAccountId: r.payroll_payable_account_id,
    taxWithheldAccountId: r.tax_withheld_account_id,
    deductionPayableAccountId: r.deduction_payable_account_id,
    loanReceivableAccountId: r.loan_receivable_account_id,
    disbursementBankGlAccountId: r.disbursement_bank_gl_account_id,
    workingDaysPerMonth: Number(r.working_days_per_month),
    hoursPerDay: String(r.hours_per_day),
    roundingMode: r.rounding_mode,
    version: Number(r.version),
    updatedAt: r.updated_at
  };
}

function mapComponent(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    componentCode: r.component_code,
    name: r.name,
    componentType: r.component_type,
    calculationMethod: r.calculation_method,
    defaultValue: String(r.default_value),
    isTaxable: Boolean(r.is_taxable),
    isActive: Boolean(r.is_active),
    createdAt: r.created_at
  };
}

function mapStructure(r, items = undefined) {
  if (!r) return null;
  const out = {
    id: r.id,
    organizationId: r.organization_id,
    structureCode: r.structure_code,
    name: r.name,
    payFrequency: r.pay_frequency,
    currencyCode: r.currency_code,
    isActive: Boolean(r.is_active),
    description: r.description,
    version: Number(r.version),
    createdAt: r.created_at
  };
  if (items !== undefined) out.items = items;
  return out;
}

function mapLoan(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeCode: r.employee_code || null,
    employeeName: r.employee_name || null,
    loanNumber: r.loan_number,
    currencyCode: r.currency_code,
    principalAmount: String(r.principal_amount),
    installmentAmount: String(r.installment_amount),
    remainingBalance: String(r.remaining_balance),
    startDate: toDateOnly(r.start_date),
    reason: r.reason,
    status: r.status,
    version: Number(r.version),
    createdAt: r.created_at
  };
}

function mapPayPeriod(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    periodCode: r.period_code,
    name: r.name,
    payFrequency: r.pay_frequency,
    periodStart: toDateOnly(r.period_start),
    periodEnd: toDateOnly(r.period_end),
    payDate: toDateOnly(r.pay_date),
    timesheetSnapshotId: r.timesheet_snapshot_id,
    status: r.status,
    createdAt: r.created_at
  };
}

async function getControlSettings(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_payroll_control_settings WHERE organization_id = $1`,
    [organizationId]
  );
  return mapControlSettings(rows[0]);
}

async function upsertControlSettings(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_payroll_control_settings (
       organization_id, currency_code, payroll_expense_account_id, payroll_payable_account_id,
       tax_withheld_account_id, deduction_payable_account_id, loan_receivable_account_id,
       disbursement_bank_gl_account_id, working_days_per_month, hours_per_day,
       rounding_mode, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (organization_id)
     DO UPDATE SET currency_code = EXCLUDED.currency_code,
                   payroll_expense_account_id = EXCLUDED.payroll_expense_account_id,
                   payroll_payable_account_id = EXCLUDED.payroll_payable_account_id,
                   tax_withheld_account_id = EXCLUDED.tax_withheld_account_id,
                   deduction_payable_account_id = EXCLUDED.deduction_payable_account_id,
                   loan_receivable_account_id = EXCLUDED.loan_receivable_account_id,
                   disbursement_bank_gl_account_id = EXCLUDED.disbursement_bank_gl_account_id,
                   working_days_per_month = EXCLUDED.working_days_per_month,
                   hours_per_day = EXCLUDED.hours_per_day,
                   rounding_mode = EXCLUDED.rounding_mode,
                   updated_by = EXCLUDED.updated_by,
                   version = hr_payroll_control_settings.version + 1
     RETURNING *`,
    [
      data.organizationId,
      data.currencyCode || 'PKR',
      data.payrollExpenseAccountId,
      data.payrollPayableAccountId,
      data.taxWithheldAccountId || null,
      data.deductionPayableAccountId || null,
      data.loanReceivableAccountId || null,
      data.disbursementBankGlAccountId || null,
      Number(data.workingDaysPerMonth ?? 26),
      Number(data.hoursPerDay ?? 8),
      data.roundingMode || 'HALF_UP',
      data.actorUserId || null
    ]
  );
  return mapControlSettings(rows[0]);
}

async function listComponents(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_payroll_components WHERE organization_id = $1 ORDER BY component_code ASC`,
    [organizationId]
  );
  return rows.map(mapComponent);
}

async function findComponentById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT * FROM hr_payroll_components WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  return mapComponent(rows[0]);
}

async function insertComponent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_payroll_components (
       organization_id, component_code, name, component_type,
       calculation_method, default_value, is_taxable, is_active, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      data.organizationId,
      data.componentCode,
      data.name,
      data.componentType,
      data.calculationMethod,
      data.defaultValue,
      data.isTaxable !== false,
      data.isActive !== false,
      data.actorUserId || null
    ]
  );
  return mapComponent(rows[0]);
}

async function listStructureItems(client, organizationId, structureId) {
  const { rows } = await client.query(
    `SELECT si.*, pc.component_code, pc.name AS component_name,
            pc.component_type, pc.calculation_method, pc.default_value
     FROM hr_salary_structure_items si
     JOIN hr_payroll_components pc
       ON pc.organization_id = si.organization_id AND pc.id = si.component_id
     WHERE si.organization_id = $1 AND si.structure_id = $2
     ORDER BY si.sequence_no ASC`,
    [organizationId, structureId]
  );
  return rows.map((r) => ({
    id: r.id,
    structureId: r.structure_id,
    componentId: r.component_id,
    sequenceNo: Number(r.sequence_no),
    overrideValue: r.override_value !== null ? String(r.override_value) : null,
    isActive: Boolean(r.is_active),
    componentCode: r.component_code,
    componentName: r.component_name,
    componentType: r.component_type,
    calculationMethod: r.calculation_method,
    defaultValue: String(r.default_value)
  }));
}

async function listStructures(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_salary_structures WHERE organization_id = $1 ORDER BY structure_code ASC`,
    [organizationId]
  );
  const out = [];
  for (const r of rows) {
    const items = await listStructureItems(client, organizationId, r.id);
    out.push(mapStructure(r, items));
  }
  return out;
}

async function findStructureById(client, organizationId, id) {
  if (!id) return null;
  const { rows } = await client.query(
    `SELECT * FROM hr_salary_structures WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  if (!rows[0]) return null;
  const items = await listStructureItems(client, organizationId, id);
  return mapStructure(rows[0], items);
}

async function insertStructure(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_salary_structures (
       organization_id, structure_code, name, pay_frequency, currency_code,
       is_active, description, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      data.organizationId,
      data.structureCode,
      data.name,
      data.payFrequency || 'MONTHLY',
      data.currencyCode || 'PKR',
      data.isActive !== false,
      data.description || null,
      data.actorUserId || null
    ]
  );
  const st = rows[0];
  for (const item of data.items || []) {
    await client.query(
      `INSERT INTO hr_salary_structure_items (
         organization_id, structure_id, component_id, sequence_no, override_value, is_active
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        data.organizationId,
        st.id,
        item.componentId,
        item.sequenceNo,
        item.overrideValue ?? null,
        item.isActive !== false
      ]
    );
  }
  return findStructureById(client, data.organizationId, st.id);
}

async function listEmployeeLoans(
  client,
  organizationId,
  { employeeId = null, status = null } = {}
) {
  const params = [organizationId];
  const where = ['el.organization_id = $1'];
  if (employeeId) {
    params.push(employeeId);
    where.push(`el.employee_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`el.status = $${params.length}`);
  }
  const { rows } = await client.query(
    `SELECT el.*, e.employee_code, e.full_name AS employee_name
     FROM hr_employee_loans el
     JOIN employees e ON e.organization_id = el.organization_id AND e.id = el.employee_id
     WHERE ${where.join(' AND ')}
     ORDER BY el.start_date DESC, el.created_at DESC`,
    params
  );
  return rows.map(mapLoan);
}

async function insertEmployeeLoan(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_employee_loans (
       organization_id, employee_id, loan_number, currency_code,
       principal_amount, installment_amount, remaining_balance,
       start_date, reason, status, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $5, $7, $8, 'ACTIVE', $9)
     RETURNING id`,
    [
      data.organizationId,
      data.employeeId,
      data.loanNumber,
      data.currencyCode || 'PKR',
      data.principalAmount,
      data.installmentAmount,
      data.startDate,
      data.reason || null,
      data.actorUserId || null
    ]
  );
  const all = await listEmployeeLoans(client, data.organizationId, { employeeId: data.employeeId });
  return all.find((l) => l.id === rows[0].id);
}

async function applyLoanDeductionInTx(client, organizationId, loanId, amount) {
  await client.query(
    `UPDATE hr_employee_loans
     SET remaining_balance = GREATEST(0, remaining_balance - $3::numeric),
         status = CASE WHEN remaining_balance - $3::numeric <= 0 THEN 'SETTLED' ELSE 'ACTIVE' END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, loanId, amount]
  );
}

async function restoreLoanDeductionInTx(client, organizationId, loanId, amount) {
  await client.query(
    `UPDATE hr_employee_loans
     SET remaining_balance = LEAST(principal_amount, remaining_balance + $3::numeric),
         status = 'ACTIVE',
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, loanId, amount]
  );
}

async function listPayPeriods(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_pay_periods WHERE organization_id = $1 ORDER BY period_start DESC`,
    [organizationId]
  );
  return rows.map(mapPayPeriod);
}

async function findPayPeriodById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT * FROM hr_pay_periods WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  return mapPayPeriod(rows[0]);
}

async function insertPayPeriod(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_pay_periods (
       organization_id, period_code, name, pay_frequency,
       period_start, period_end, pay_date, timesheet_snapshot_id, status, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'OPEN', $9)
     RETURNING *`,
    [
      data.organizationId,
      data.periodCode,
      data.name,
      data.payFrequency || 'MONTHLY',
      data.periodStart,
      data.periodEnd,
      data.payDate,
      data.timesheetSnapshotId || null,
      data.actorUserId || null
    ]
  );
  return mapPayPeriod(rows[0]);
}

async function updatePayPeriodStatus(client, organizationId, id, status) {
  await client.query(
    `UPDATE hr_pay_periods SET status = $3 WHERE organization_id = $1 AND id = $2`,
    [organizationId, id, status]
  );
}

module.exports = {
  getControlSettings,
  upsertControlSettings,
  listComponents,
  findComponentById,
  insertComponent,
  listStructures,
  findStructureById,
  insertStructure,
  listEmployeeLoans,
  insertEmployeeLoan,
  applyLoanDeductionInTx,
  restoreLoanDeductionInTx,
  listPayPeriods,
  findPayPeriodById,
  insertPayPeriod,
  updatePayPeriodStatus
};
