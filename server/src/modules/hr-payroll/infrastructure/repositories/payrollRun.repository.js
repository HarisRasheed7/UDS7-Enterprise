'use strict';

function mapPayslipLine(r) {
  return {
    id: r.id,
    lineNumber: Number(r.line_number),
    componentId: r.component_id,
    componentCodeSnapshot: r.component_code_snapshot,
    componentNameSnapshot: r.component_name_snapshot,
    componentType: r.component_type,
    amount: String(r.amount),
    isDeduction: Boolean(r.is_deduction)
  };
}

function mapPayslip(r, lines = undefined) {
  if (!r) return null;
  const out = {
    id: r.id,
    organizationId: r.organization_id,
    payrollRunId: r.payroll_run_id,
    employeeId: r.employee_id,
    payslipNumber: r.payslip_number,
    employeeCodeSnapshot: r.employee_code_snapshot,
    employeeNameSnapshot: r.employee_name_snapshot,
    bankIbanSnapshot: r.bank_iban_snapshot,
    currencyCode: r.currency_code,
    baseSalarySnapshot: String(r.base_salary_snapshot),
    allowancesSnapshot: String(r.allowances_snapshot),
    overtimeHoursSnapshot: String(r.overtime_hours_snapshot),
    unpaidLeaveDaysSnapshot: String(r.unpaid_leave_days_snapshot),
    overtimePay: String(r.overtime_pay),
    bonusesTotal: String(r.bonuses_total),
    unpaidLeaveDeduction: String(r.unpaid_leave_deduction),
    grossEarnings: String(r.gross_earnings),
    otherDeductions: String(r.other_deductions),
    taxDeducted: String(r.tax_deducted),
    loanDeducted: String(r.loan_deducted),
    loanId: r.loan_id,
    totalDeductions: String(r.total_deductions),
    netPay: String(r.net_pay),
    isTerminationSettlement: Boolean(r.is_termination_settlement),
    createdAt: r.created_at
  };
  if (lines !== undefined) out.lines = lines;
  return out;
}

function mapPayrollRun(r, payslips = undefined) {
  if (!r) return null;
  const out = {
    id: r.id,
    organizationId: r.organization_id,
    companyId: r.company_id,
    branchId: r.branch_id,
    payPeriodId: r.pay_period_id,
    periodCode: r.period_code || null,
    salaryStructureId: r.salary_structure_id,
    timesheetSnapshotId: r.timesheet_snapshot_id,
    runNumber: r.run_number,
    runType: r.run_type,
    currencyCode: r.currency_code,
    totalEmployees: Number(r.total_employees),
    totalGrossPay: String(r.total_gross_pay),
    totalDeductions: String(r.total_deductions),
    totalTaxWithheld: String(r.total_tax_withheld),
    totalLoanRecovered: String(r.total_loan_recovered),
    totalNetPay: String(r.total_net_pay),
    status: r.status,
    glJournalEntryId: r.gl_journal_entry_id,
    paymentJournalEntryId: r.payment_journal_entry_id,
    reversalJournalEntryId: r.reversal_journal_entry_id,
    notes: r.notes,
    idempotencyKey: r.idempotency_key,
    createdBy: r.created_by,
    calculatedBy: r.calculated_by,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    postedBy: r.posted_by,
    postedAt: r.posted_at,
    paidBy: r.paid_by,
    paidAt: r.paid_at,
    reversedBy: r.reversed_by,
    reversedAt: r.reversed_at,
    reversalReason: r.reversal_reason,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
  if (payslips !== undefined) out.payslips = payslips;
  return out;
}

async function listPayslipsByRun(client, organizationId, runId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_payslips
     WHERE organization_id = $1 AND payroll_run_id = $2
     ORDER BY employee_code_snapshot ASC`,
    [organizationId, runId]
  );
  const res = [];
  for (const r of rows) {
    const { rows: lnRows } = await client.query(
      `SELECT * FROM hr_payslip_lines
       WHERE organization_id = $1 AND payslip_id = $2
       ORDER BY line_number ASC`,
      [organizationId, r.id]
    );
    res.push(mapPayslip(r, lnRows.map(mapPayslipLine)));
  }
  return res;
}

async function findPayslipById(client, organizationId, payslipId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_payslips WHERE organization_id = $1 AND id = $2`,
    [organizationId, payslipId]
  );
  if (!rows[0]) return null;
  const { rows: lnRows } = await client.query(
    `SELECT * FROM hr_payslip_lines WHERE organization_id = $1 AND payslip_id = $2 ORDER BY line_number ASC`,
    [organizationId, payslipId]
  );
  return mapPayslip(rows[0], lnRows.map(mapPayslipLine));
}

async function listPayrollRuns(client, organizationId, { status = null } = {}) {
  const params = [organizationId];
  let extra = '';
  if (status) {
    params.push(status);
    extra = ' AND pr.status = $2';
  }
  const { rows } = await client.query(
    `SELECT pr.*, pp.period_code
     FROM hr_payroll_runs pr
     JOIN hr_pay_periods pp ON pp.organization_id = pr.organization_id AND pp.id = pr.pay_period_id
     WHERE pr.organization_id = $1${extra}
     ORDER BY pr.created_at DESC`,
    params
  );
  return rows.map((r) => mapPayrollRun(r));
}

async function findPayrollRunById(client, organizationId, runId, includePayslips = true) {
  const { rows } = await client.query(
    `SELECT pr.*, pp.period_code
     FROM hr_payroll_runs pr
     JOIN hr_pay_periods pp ON pp.organization_id = pr.organization_id AND pp.id = pr.pay_period_id
     WHERE pr.organization_id = $1 AND pr.id = $2`,
    [organizationId, runId]
  );
  if (!rows[0]) return null;
  const payslips = includePayslips
    ? await listPayslipsByRun(client, organizationId, runId)
    : undefined;
  return mapPayrollRun(rows[0], payslips);
}

async function replaceRunPayslips(client, organizationId, runId, payslips) {
  await client.query(`DELETE FROM hr_payslips WHERE organization_id = $1 AND payroll_run_id = $2`, [
    organizationId,
    runId
  ]);
  for (const ps of payslips || []) {
    const { rows } = await client.query(
      `INSERT INTO hr_payslips (
         organization_id, payroll_run_id, employee_id, payslip_number,
         employee_code_snapshot, employee_name_snapshot, bank_iban_snapshot, currency_code,
         base_salary_snapshot, allowances_snapshot, overtime_hours_snapshot, unpaid_leave_days_snapshot,
         overtime_pay, bonuses_total, unpaid_leave_deduction, gross_earnings,
         other_deductions, tax_deducted, loan_deducted, loan_id, total_deductions, net_pay,
         is_termination_settlement
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6, $7, $8,
         $9, $10, $11, $12,
         $13, $14, $15, $16,
         $17, $18, $19, $20, $21, $22,
         $23
       ) RETURNING id`,
      [
        organizationId,
        runId,
        ps.employeeId,
        ps.payslipNumber,
        ps.employeeCodeSnapshot,
        ps.employeeNameSnapshot,
        ps.bankIbanSnapshot || null,
        ps.currencyCode || 'PKR',
        ps.baseSalarySnapshot,
        ps.allowancesSnapshot,
        ps.overtimeHoursSnapshot,
        ps.unpaidLeaveDaysSnapshot,
        ps.overtimePay,
        ps.bonusesTotal,
        ps.unpaidLeaveDeduction,
        ps.grossEarnings,
        ps.otherDeductions,
        ps.taxDeducted,
        ps.loanDeducted,
        ps.loanId || null,
        ps.totalDeductions,
        ps.netPay,
        Boolean(ps.isTerminationSettlement)
      ]
    );
    const payslipId = rows[0].id;
    for (const ln of ps.lines || []) {
      await client.query(
        `INSERT INTO hr_payslip_lines (
           organization_id, payslip_id, line_number, component_id,
           component_code_snapshot, component_name_snapshot, component_type, amount, is_deduction
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          organizationId,
          payslipId,
          ln.lineNumber,
          ln.componentId || null,
          ln.componentCodeSnapshot,
          ln.componentNameSnapshot,
          ln.componentType,
          ln.amount,
          Boolean(ln.isDeduction)
        ]
      );
    }
  }
}

async function insertPayrollRun(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_payroll_runs (
       organization_id, company_id, branch_id, pay_period_id, salary_structure_id,
       timesheet_snapshot_id, run_number, run_type, currency_code,
       total_employees, total_gross_pay, total_deductions, total_tax_withheld,
       total_loan_recovered, total_net_pay, status, notes, idempotency_key,
       created_by, calculated_by
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9,
       $10, $11, $12, $13,
       $14, $15, 'CALCULATED', $16, $17,
       $18, $18
     ) RETURNING id`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.payPeriodId,
      data.salaryStructureId || null,
      data.timesheetSnapshotId || null,
      data.runNumber,
      data.runType || 'REGULAR',
      data.currencyCode || 'PKR',
      data.totalEmployees,
      data.totalGrossPay,
      data.totalDeductions,
      data.totalTaxWithheld,
      data.totalLoanRecovered,
      data.totalNetPay,
      data.notes || null,
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  const runId = rows[0].id;
  await replaceRunPayslips(client, data.organizationId, runId, data.payslips);
  return findPayrollRunById(client, data.organizationId, runId, true);
}

async function updateRecalculatedRun(client, organizationId, runId, data) {
  await client.query(
    `UPDATE hr_payroll_runs
     SET salary_structure_id = $3,
         timesheet_snapshot_id = $4,
         total_employees = $5,
         total_gross_pay = $6,
         total_deductions = $7,
         total_tax_withheld = $8,
         total_loan_recovered = $9,
         total_net_pay = $10,
         status = 'CALCULATED',
         calculated_by = $11,
         approved_by = NULL,
         approved_at = NULL,
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      runId,
      data.salaryStructureId || null,
      data.timesheetSnapshotId || null,
      data.totalEmployees,
      data.totalGrossPay,
      data.totalDeductions,
      data.totalTaxWithheld,
      data.totalLoanRecovered,
      data.totalNetPay,
      data.actorUserId || null
    ]
  );
  await replaceRunPayslips(client, organizationId, runId, data.payslips);
  return findPayrollRunById(client, organizationId, runId, true);
}

async function markPayrollRunDecided(client, organizationId, runId, { approved, actorUserId }) {
  await client.query(
    `UPDATE hr_payroll_runs
     SET status = $3::varchar,
         approved_by = $4::uuid,
         approved_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, runId, approved ? 'APPROVED' : 'REJECTED', actorUserId || null]
  );
  return findPayrollRunById(client, organizationId, runId, true);
}

async function markPayrollRunPosted(
  client,
  organizationId,
  runId,
  { actorUserId, glJournalEntryId }
) {
  await client.query(
    `UPDATE hr_payroll_runs
     SET status = 'POSTED',
         gl_journal_entry_id = $3,
         posted_by = $4,
         posted_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, runId, glJournalEntryId || null, actorUserId || null]
  );
  return findPayrollRunById(client, organizationId, runId, true);
}

async function markPayrollRunPaid(
  client,
  organizationId,
  runId,
  { actorUserId, paymentJournalEntryId }
) {
  await client.query(
    `UPDATE hr_payroll_runs
     SET status = 'PAID',
         payment_journal_entry_id = $3,
         paid_by = $4,
         paid_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, runId, paymentJournalEntryId || null, actorUserId || null]
  );
  return findPayrollRunById(client, organizationId, runId, true);
}

async function markPayrollRunReversed(
  client,
  organizationId,
  runId,
  { actorUserId, reversalJournalEntryId, reason }
) {
  await client.query(
    `UPDATE hr_payroll_runs
     SET status = 'REVERSED',
         reversal_journal_entry_id = $3,
         reversed_by = $4,
         reversed_at = NOW(),
         reversal_reason = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, runId, reversalJournalEntryId || null, actorUserId || null, reason]
  );
  return findPayrollRunById(client, organizationId, runId, true);
}

module.exports = {
  listPayslipsByRun,
  findPayslipById,
  listPayrollRuns,
  findPayrollRunById,
  insertPayrollRun,
  updateRecalculatedRun,
  markPayrollRunDecided,
  markPayrollRunPosted,
  markPayrollRunPaid,
  markPayrollRunReversed
};
