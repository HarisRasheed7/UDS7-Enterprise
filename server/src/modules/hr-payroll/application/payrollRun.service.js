'use strict';

const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { accountingService } = require('../../accounting');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { renderPayslipPdfBuffer } = require('./payrollPdf');
const {
  assertVersion,
  authorizePayroll,
  emitPayrollAudit,
  runWithPayrollIdempotency
} = require('./payrollSupport');

async function computePayslipsInTx(
  client,
  orgId,
  {
    payPeriod,
    salaryStructureId,
    timesheetSnapshotId,
    runType = 'REGULAR',
    employeeIds = null,
    adjustments = []
  }
) {
  const controlSettings = (await repo.getControlSettings(client, orgId)) || {
    currencyCode: 'PKR',
    workingDaysPerMonth: 26,
    hoursPerDay: '8.00',
    roundingMode: 'HALF_UP'
  };

  let structureItems = [];
  if (salaryStructureId) {
    const struct = await repo.findStructureById(client, orgId, salaryStructureId);
    if (!struct) throw new NotFoundError(`Salary structure ${salaryStructureId} not found.`);
    structureItems = struct.items || [];
  }

  const effectiveSnapshotId = timesheetSnapshotId || payPeriod.timesheetSnapshotId || null;
  let snapshotByEmp = new Map();
  if (effectiveSnapshotId) {
    const lines = await repo.findLockedTimesheetSnapshotLines(client, orgId, effectiveSnapshotId);
    if (lines === null) {
      throw new NotFoundError(`Timesheet snapshot ${effectiveSnapshotId} not found.`);
    }
    snapshotByEmp = new Map(lines.map((l) => [l.employeeId, l]));
  }

  const includeTerminated = runType === 'TERMINATION_SETTLEMENT';
  const empEntries = await repo.findEmployeesForPayroll(client, orgId, {
    employeeIds,
    includeTerminated
  });
  if (empEntries.length === 0) {
    throw new BusinessRuleError('No eligible employees found for payroll calculation.');
  }

  const activeLoans = await repo.listEmployeeLoans(client, orgId, { status: 'ACTIVE' });
  const loanByEmp = new Map();
  for (const ln of activeLoans) {
    if (!loanByEmp.has(ln.employeeId)) loanByEmp.set(ln.employeeId, ln);
  }
  const adjByEmp = new Map((adjustments || []).map((a) => [a.employeeId, a]));

  const payslips = [];
  for (const entry of empEntries) {
    if (!entry.contract) continue;
    const payslipNumber = await repo.allocatePayrollSequence(client, orgId, 'PAYSLIP', 'PSL');
    const calc = domain.calculateEmployeePayslip({
      employee: entry.employee,
      contract: entry.contract,
      structureItems,
      timesheetLine: snapshotByEmp.get(entry.employee.id) || null,
      activeLoan: loanByEmp.get(entry.employee.id) || null,
      adjustment: adjByEmp.get(entry.employee.id) || null,
      controlSettings,
      isTerminationSettlement: runType === 'TERMINATION_SETTLEMENT'
    });
    payslips.push({
      payslipNumber,
      ...calc
    });
  }

  if (payslips.length === 0) {
    throw new BusinessRuleError(
      'No selected employees have an active PKR compensation contract to calculate payroll.'
    );
  }

  const totals = domain.summarizePayrollRun(payslips);
  return {
    currencyCode: controlSettings.currencyCode || 'PKR',
    effectiveSnapshotId,
    payslips,
    totals
  };
}

async function listPayrollRuns({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPayrollRuns(client, tenantContext.organizationId, filters)
  );
}

async function getPayrollRunById({ pool, tenantContext, tenantCache = null, runId }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const run = await repo.findPayrollRunById(client, tenantContext.organizationId, runId, true);
    if (!run) throw new NotFoundError('Payroll run not found.');
    return run;
  });
}

async function createAndCalculatePayrollRun({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_CALCULATE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executeRun = async () => {
      const payPeriod = await repo.findPayPeriodById(client, orgId, payload.payPeriodId);
      if (!payPeriod) throw new NotFoundError(`Pay period ${payload.payPeriodId} not found.`);
      if (payPeriod.status === 'CLOSED') {
        throw new BusinessRuleError(`Pay period ${payPeriod.periodCode} is CLOSED.`);
      }

      const computed = await computePayslipsInTx(client, orgId, {
        payPeriod,
        salaryStructureId: payload.salaryStructureId || null,
        timesheetSnapshotId: payload.timesheetSnapshotId || null,
        runType: payload.runType || 'REGULAR',
        employeeIds: payload.employeeIds || null,
        adjustments: payload.adjustments || []
      });

      const runNumber = await repo.allocatePayrollSequence(client, orgId, 'PAYROLL_RUN', 'PRN');
      const created = await repo.insertPayrollRun(client, {
        organizationId: orgId,
        companyId: payload.companyId || null,
        branchId: payload.branchId || null,
        payPeriodId: payPeriod.id,
        salaryStructureId: payload.salaryStructureId || null,
        timesheetSnapshotId: computed.effectiveSnapshotId,
        runNumber,
        runType: payload.runType || 'REGULAR',
        currencyCode: computed.currencyCode,
        ...computed.totals,
        payslips: computed.payslips,
        notes: payload.notes || null,
        idempotencyKey: payload.idempotencyKey || null,
        actorUserId: tenantContext.userId || null
      });

      await repo.updatePayPeriodStatus(client, orgId, payPeriod.id, 'PROCESSING');

      await emitPayrollAudit(client, tenantContext, {
        action: 'HR_PAYROLL_RUN_CALCULATED',
        entityType: 'hr_payroll_run',
        auditEntityType: 'PAYROLL_RUN',
        entityId: created.id,
        documentNumber: created.runNumber,
        summary: `Calculated payroll run ${created.runNumber} (${created.totalEmployees} payslips, Net ${created.currencyCode} ${created.totalNetPay})`,
        outboxEventType: 'hr.payroll.calculated',
        outboxPayload: {
          payrollRunId: created.id,
          runNumber: created.runNumber,
          totalNetPay: created.totalNetPay
        },
        context
      });

      return created;
    };

    if (payload.idempotencyKey) {
      const idem = await runWithPayrollIdempotency(client, tenantContext, {
        operationScope: 'PAYROLL_RUN_CALC',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: payload,
        responseStatus: 201,
        execute: executeRun
      });
      return idem.data;
    }

    return executeRun();
  });
}

async function recalculatePayrollRun({
  pool,
  tenantContext,
  tenantCache = null,
  runId,
  payload,
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_CALCULATE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findPayrollRunById(client, orgId, runId, false);
    if (!existing) throw new NotFoundError('Payroll run not found.');
    assertVersion(existing.version, payload.expectedVersion, 'payroll run');
    domain.assertPayrollRerunAllowed(existing);

    const payPeriod = await repo.findPayPeriodById(client, orgId, existing.payPeriodId);
    const computed = await computePayslipsInTx(client, orgId, {
      payPeriod,
      salaryStructureId:
        payload.salaryStructureId !== undefined
          ? payload.salaryStructureId
          : existing.salaryStructureId,
      timesheetSnapshotId:
        payload.timesheetSnapshotId !== undefined
          ? payload.timesheetSnapshotId
          : existing.timesheetSnapshotId,
      runType: existing.runType,
      adjustments: payload.adjustments || []
    });

    const updated = await repo.updateRecalculatedRun(client, orgId, runId, {
      salaryStructureId:
        payload.salaryStructureId !== undefined
          ? payload.salaryStructureId
          : existing.salaryStructureId,
      timesheetSnapshotId: computed.effectiveSnapshotId,
      ...computed.totals,
      payslips: computed.payslips,
      actorUserId: tenantContext.userId || null
    });

    await emitPayrollAudit(client, tenantContext, {
      action: 'HR_PAYROLL_RUN_RECALCULATED',
      entityType: 'hr_payroll_run',
      auditEntityType: 'PAYROLL_RUN',
      entityId: updated.id,
      documentNumber: updated.runNumber,
      summary: `Recalculated payroll run ${updated.runNumber} (Net ${updated.currencyCode} ${updated.totalNetPay})`,
      context
    });

    return updated;
  });
}

async function decidePayrollRun({
  pool,
  tenantContext,
  tenantCache = null,
  runId,
  payload,
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_APPROVE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findPayrollRunById(client, orgId, runId, false);
    if (!existing) throw new NotFoundError('Payroll run not found.');
    assertVersion(existing.version, payload.expectedVersion, 'payroll run');
    domain.assertPayrollApprovalAllowed(existing, tenantContext.userId);

    const approved = payload.decision === 'APPROVE';
    const updated = await repo.markPayrollRunDecided(client, orgId, runId, {
      approved,
      actorUserId: tenantContext.userId || null
    });

    await emitPayrollAudit(client, tenantContext, {
      action: approved ? 'HR_PAYROLL_RUN_APPROVED' : 'HR_PAYROLL_RUN_REJECTED',
      entityType: 'hr_payroll_run',
      auditEntityType: 'PAYROLL_RUN',
      entityId: updated.id,
      documentNumber: updated.runNumber,
      summary: `${approved ? 'Approved' : 'Rejected'} payroll run ${updated.runNumber}`,
      outboxEventType: approved ? 'hr.payroll.approved' : 'hr.payroll.rejected',
      outboxPayload: { payrollRunId: updated.id, status: updated.status },
      context
    });

    return updated;
  });
}

async function postPayrollRunToGl({
  pool,
  tenantContext,
  tenantCache = null,
  runId,
  payload = {},
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_POST_PAY
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executePost = async () => {
      const existing = await repo.findPayrollRunById(client, orgId, runId, true);
      if (!existing) throw new NotFoundError('Payroll run not found.');
      assertVersion(existing.version, payload.expectedVersion, 'payroll run');
      domain.assertPayrollPostAllowed(existing, tenantContext.userId);

      const control = await repo.getControlSettings(client, orgId);
      const glLines = domain.buildPayrollAccrualGlLines({
        run: existing,
        controlSettings: control,
        memo: payload.memo
      });

      const payPeriod = await repo.findPayPeriodById(client, orgId, existing.payPeriodId);
      let glJournalEntryId = null;
      if (glLines.length > 0) {
        const journal = await accountingService.postAutomatedEntryInTx(
          client,
          tenantContext,
          {
            companyId: existing.companyId || null,
            branchId: existing.branchId || null,
            postingDate: payload.postingDate || (payPeriod ? payPeriod.periodEnd : undefined),
            sourceModule: 'HR_PAYROLL',
            sourceDocumentType: 'PAYROLL_ACCRUAL',
            sourceDocumentId: existing.id,
            currencyCode: existing.currencyCode,
            functionalCurrency: existing.currencyCode,
            exchangeRate: '1.00000000',
            memo: payload.memo || `Payroll Accrual ${existing.runNumber}`,
            lines: glLines,
            idempotencyKey: `payroll-post-${existing.id}`
          },
          context
        );
        glJournalEntryId = journal.id;
      }

      for (const ps of existing.payslips || []) {
        if (ps.loanId && Number(ps.loanDeducted) > 0) {
          await repo.applyLoanDeductionInTx(client, orgId, ps.loanId, ps.loanDeducted);
        }
      }

      const posted = await repo.markPayrollRunPosted(client, orgId, runId, {
        actorUserId: tenantContext.userId || null,
        glJournalEntryId
      });

      await emitPayrollAudit(client, tenantContext, {
        action: 'HR_PAYROLL_RUN_POSTED',
        entityType: 'hr_payroll_run',
        auditEntityType: 'PAYROLL_RUN',
        entityId: posted.id,
        documentNumber: posted.runNumber,
        summary: `Posted payroll run ${posted.runNumber} accrual journal to GL`,
        outboxEventType: 'hr.payroll.posted',
        outboxPayload: { payrollRunId: posted.id, glJournalEntryId },
        context
      });

      return posted;
    };

    if (payload.idempotencyKey) {
      const idem = await runWithPayrollIdempotency(client, tenantContext, {
        operationScope: 'PAYROLL_RUN_POST',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: { runId, ...payload },
        responseStatus: 200,
        execute: executePost
      });
      return idem.data;
    }

    return executePost();
  });
}

async function payPayrollRun({
  pool,
  tenantContext,
  tenantCache = null,
  runId,
  payload = {},
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_POST_PAY
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;

    const executePay = async () => {
      const existing = await repo.findPayrollRunById(client, orgId, runId, false);
      if (!existing) throw new NotFoundError('Payroll run not found.');
      assertVersion(existing.version, payload.expectedVersion, 'payroll run');
      domain.assertPayrollPayAllowed(existing, tenantContext.userId);

      const control = await repo.getControlSettings(client, orgId);
      if (payload.bankGlAccountId) {
        const gl = await repo.findGlAccountById(client, orgId, payload.bankGlAccountId);
        if (!gl || gl.status !== 'ACTIVE') {
          throw new NotFoundError(`Active bank GL account ${payload.bankGlAccountId} not found.`);
        }
      }

      const glLines = domain.buildPayrollDisbursementGlLines({
        run: existing,
        controlSettings: control,
        bankGlAccountId: payload.bankGlAccountId,
        memo: payload.memo
      });

      const payPeriod = await repo.findPayPeriodById(client, orgId, existing.payPeriodId);
      let paymentJournalEntryId = null;
      if (glLines.length > 0) {
        const journal = await accountingService.postAutomatedEntryInTx(
          client,
          tenantContext,
          {
            companyId: existing.companyId || null,
            branchId: existing.branchId || null,
            postingDate: payload.postingDate || (payPeriod ? payPeriod.payDate : undefined),
            sourceModule: 'HR_PAYROLL',
            sourceDocumentType: 'PAYROLL_DISBURSEMENT',
            sourceDocumentId: existing.id,
            currencyCode: existing.currencyCode,
            functionalCurrency: existing.currencyCode,
            exchangeRate: '1.00000000',
            memo: payload.memo || `Payroll Disbursement ${existing.runNumber}`,
            lines: glLines,
            idempotencyKey: `payroll-pay-${existing.id}`
          },
          context
        );
        paymentJournalEntryId = journal.id;
      }

      const paid = await repo.markPayrollRunPaid(client, orgId, runId, {
        actorUserId: tenantContext.userId || null,
        paymentJournalEntryId
      });

      if (existing.runType === 'REGULAR') {
        await repo.updatePayPeriodStatus(client, orgId, existing.payPeriodId, 'CLOSED');
      }

      await emitPayrollAudit(client, tenantContext, {
        action: 'HR_PAYROLL_RUN_PAID',
        entityType: 'hr_payroll_run',
        auditEntityType: 'PAYROLL_RUN',
        entityId: paid.id,
        documentNumber: paid.runNumber,
        summary: `Disbursed net payroll ${paid.runNumber} (${paid.currencyCode} ${paid.totalNetPay})`,
        outboxEventType: 'hr.payroll.paid',
        outboxPayload: { payrollRunId: paid.id, paymentJournalEntryId },
        context
      });

      return paid;
    };

    if (payload.idempotencyKey) {
      const idem = await runWithPayrollIdempotency(client, tenantContext, {
        operationScope: 'PAYROLL_RUN_PAY',
        idempotencyKey: payload.idempotencyKey,
        requestPayload: { runId, ...payload },
        responseStatus: 200,
        execute: executePay
      });
      return idem.data;
    }

    return executePay();
  });
}

async function reversePayrollRun({
  pool,
  tenantContext,
  tenantCache = null,
  runId,
  payload,
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_REVERSE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findPayrollRunById(client, orgId, runId, true);
    if (!existing) throw new NotFoundError('Payroll run not found.');
    assertVersion(existing.version, payload.expectedVersion, 'payroll run');
    domain.assertPayrollReverseAllowed(existing);

    const payPeriod = await repo.findPayPeriodById(client, orgId, existing.payPeriodId);
    let reversalJournalEntryId = null;
    if (existing.glJournalEntryId) {
      const revRes = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        existing.glJournalEntryId,
        {
          reversalPostingDate:
            payload.reversalDate || (payPeriod ? payPeriod.periodEnd : undefined),
          reversalReason: `Payroll Reversal (${existing.runNumber}): ${payload.reason}`,
          sourceModule: 'HR_PAYROLL',
          sourceDocumentType: 'PAYROLL_REVERSAL',
          sourceDocumentId: existing.id
        },
        context
      );
      reversalJournalEntryId = revRes.reversalEntry ? revRes.reversalEntry.id : null;
    }

    for (const ps of existing.payslips || []) {
      if (ps.loanId && Number(ps.loanDeducted) > 0) {
        await repo.restoreLoanDeductionInTx(client, orgId, ps.loanId, ps.loanDeducted);
      }
    }

    const reversed = await repo.markPayrollRunReversed(client, orgId, runId, {
      actorUserId: tenantContext.userId || null,
      reversalJournalEntryId,
      reason: payload.reason
    });

    await emitPayrollAudit(client, tenantContext, {
      action: 'HR_PAYROLL_RUN_REVERSED',
      entityType: 'hr_payroll_run',
      auditEntityType: 'PAYROLL_RUN',
      entityId: reversed.id,
      documentNumber: reversed.runNumber,
      summary: `Reversed posted payroll run ${reversed.runNumber}: ${payload.reason}`,
      outboxEventType: 'hr.payroll.reversed',
      outboxPayload: { payrollRunId: reversed.id, reversalJournalEntryId },
      context
    });

    return reversed;
  });
}

async function generatePayslipPdf({
  pool,
  tenantContext,
  tenantCache = null,
  payslipId,
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_EXPORT
  });

  const { payslip, run } = await withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const ps = await repo.findPayslipById(client, orgId, payslipId);
    if (!ps) throw new NotFoundError('Payslip not found.');
    const r = await repo.findPayrollRunById(client, orgId, ps.payrollRunId, false);
    await emitPayrollAudit(client, tenantContext, {
      action: 'HR_PAYSLIP_PDF_EXPORTED',
      entityType: 'hr_payslip',
      auditEntityType: 'PAYSLIP',
      entityId: ps.id,
      documentNumber: ps.payslipNumber,
      summary: `Generated official PDF payslip ${ps.payslipNumber}`,
      context
    });
    return { payslip: ps, run: r };
  });

  const buffer = await renderPayslipPdfBuffer(payslip, run);
  return {
    filename: `${payslip.payslipNumber}.pdf`,
    mimeType: 'application/pdf',
    buffer
  };
}

function escapeCsvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

async function exportPayrollBankRegisterCsv({
  pool,
  tenantContext,
  tenantCache = null,
  runId,
  context = {}
}) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_EXPORT
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const run = await repo.findPayrollRunById(client, orgId, runId, true);
    if (!run) throw new NotFoundError('Payroll run not found.');

    const header = [
      'PayslipNumber',
      'EmployeeCode',
      'EmployeeName',
      'BankIBAN',
      'Currency',
      'GrossEarnings',
      'TaxDeducted',
      'LoanDeducted',
      'OtherDeductions',
      'NetPay'
    ].join(',');

    const rows = (run.payslips || []).map((ps) =>
      [
        ps.payslipNumber,
        ps.employeeCodeSnapshot,
        ps.employeeNameSnapshot,
        ps.bankIbanSnapshot || '',
        ps.currencyCode,
        ps.grossEarnings,
        ps.taxDeducted,
        ps.loanDeducted,
        ps.otherDeductions,
        ps.netPay
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    const csv = [header, ...rows].join('\n');

    await emitPayrollAudit(client, tenantContext, {
      action: 'HR_PAYROLL_REGISTER_EXPORTED',
      entityType: 'hr_payroll_report',
      auditEntityType: 'REPORT',
      entityId: run.id,
      documentNumber: run.runNumber,
      summary: `Exported bank salary transfer CSV for ${run.runNumber} (${(run.payslips || []).length} rows)`,
      context
    });

    return {
      filename: `${run.runNumber}-bank-register.csv`,
      mimeType: 'text/csv',
      rowCount: (run.payslips || []).length,
      csv
    };
  });
}

async function listPayrollAuditEvents({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizePayroll({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.HR_PAYROLL_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPayrollAuditEvents(client, tenantContext.organizationId, query)
  );
}

module.exports = {
  listPayrollRuns,
  getPayrollRunById,
  createAndCalculatePayrollRun,
  recalculatePayrollRun,
  decidePayrollRun,
  postPayrollRunToGl,
  payPayrollRun,
  reversePayrollRun,
  generatePayslipPdf,
  exportPayrollBankRegisterCsv,
  listPayrollAuditEvents
};
