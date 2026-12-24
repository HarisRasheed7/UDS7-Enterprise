'use strict';

const Decimal = require('decimal.js');
const { BusinessRuleError, ForbiddenError, ValidationError } = require('../../../utils/errors');
const { toMoney4 } = require('./payrollCalculationEngine');

function assertPayrollRerunAllowed(run) {
  if (!run) throw new BusinessRuleError('Payroll run not found.');
  if (!['DRAFT', 'CALCULATED', 'REJECTED'].includes(run.status)) {
    throw new BusinessRuleError(
      `Cannot recalculate payroll run ${run.runNumber} in status ${run.status}.`
    );
  }
}

function assertPayrollApprovalAllowed(run, actorUserId) {
  if (!run) throw new BusinessRuleError('Payroll run not found.');
  if (run.status !== 'CALCULATED') {
    throw new BusinessRuleError(
      `Payroll run ${run.runNumber} cannot be decided from status ${run.status}.`
    );
  }
  if (actorUserId && (run.createdBy === actorUserId || run.calculatedBy === actorUserId)) {
    throw new ForbiddenError(
      `Segregation of Duties (SOD_PAYROLL_CALC_APPROVAL): preparer cannot self-approve payroll run ${run.runNumber}.`
    );
  }
}

function assertPayrollPostAllowed(run, actorUserId) {
  if (!run) throw new BusinessRuleError('Payroll run not found.');
  if (run.status !== 'APPROVED') {
    throw new BusinessRuleError(
      `Payroll run ${run.runNumber} must be APPROVED before GL posting (current status ${run.status}).`
    );
  }
  if (actorUserId && (run.createdBy === actorUserId || run.calculatedBy === actorUserId)) {
    throw new ForbiddenError(
      `Segregation of Duties (SOD_PAYROLL_CALC_POST): preparer cannot self-post payroll run ${run.runNumber}.`
    );
  }
}

function assertPayrollPayAllowed(run, actorUserId) {
  if (!run) throw new BusinessRuleError('Payroll run not found.');
  if (run.status !== 'POSTED') {
    throw new BusinessRuleError(
      `Payroll run ${run.runNumber} must be POSTED to GL before payment disbursement (current status ${run.status}).`
    );
  }
  if (actorUserId && (run.createdBy === actorUserId || run.calculatedBy === actorUserId)) {
    throw new ForbiddenError(
      `Segregation of Duties (SOD_PAYROLL_CALC_POST): preparer cannot self-disburse payroll run ${run.runNumber}.`
    );
  }
}

function assertPayrollReverseAllowed(run) {
  if (!run) throw new BusinessRuleError('Payroll run not found.');
  if (run.status !== 'POSTED') {
    throw new BusinessRuleError(
      `Only POSTED unpaid payroll runs can be reversed cleanly; current status is ${run.status}.`
    );
  }
}

/**
 * Produces balanced double-entry GL accrual lines:
 *   DEBIT  Payroll Expense (totalGrossPay)
 *   CREDIT Tax Withheld Payable (totalTaxWithheld)
 *   CREDIT Employee Loan Receivable (totalLoanRecovered)
 *   CREDIT Other Deductions Payable (otherDeductions)
 *   CREDIT Net Payroll Payable (totalNetPay)
 */
function buildPayrollAccrualGlLines({ run, controlSettings, memo }) {
  if (
    !controlSettings ||
    !controlSettings.payrollExpenseAccountId ||
    !controlSettings.payrollPayableAccountId
  ) {
    throw new BusinessRuleError(
      'Payroll GL control settings (expense & payable accounts) must be configured before posting.'
    );
  }

  const gross = new Decimal(run.totalGrossPay || 0);
  if (gross.lte(0)) {
    return [];
  }

  const tax = new Decimal(run.totalTaxWithheld || 0);
  const loan = new Decimal(run.totalLoanRecovered || 0);
  const totalDed = new Decimal(run.totalDeductions || 0);
  const otherDed = Decimal.max(0, totalDed.sub(tax).sub(loan));
  const net = new Decimal(run.totalNetPay || 0);

  const lines = [
    {
      accountId: controlSettings.payrollExpenseAccountId,
      debitAmount: toMoney4(gross),
      creditAmount: '0.0000',
      description: `${memo || run.runNumber} — Gross Payroll Expense`
    }
  ];

  if (tax.gt(0)) {
    lines.push({
      accountId: controlSettings.taxWithheldAccountId || controlSettings.payrollPayableAccountId,
      debitAmount: '0.0000',
      creditAmount: toMoney4(tax),
      description: `${memo || run.runNumber} — Payroll Tax Withheld`
    });
  }

  if (loan.gt(0)) {
    lines.push({
      accountId:
        controlSettings.loanReceivableAccountId ||
        controlSettings.deductionPayableAccountId ||
        controlSettings.payrollPayableAccountId,
      debitAmount: '0.0000',
      creditAmount: toMoney4(loan),
      description: `${memo || run.runNumber} — Employee Loan Recovery`
    });
  }

  if (otherDed.gt(0)) {
    lines.push({
      accountId:
        controlSettings.deductionPayableAccountId || controlSettings.payrollPayableAccountId,
      debitAmount: '0.0000',
      creditAmount: toMoney4(otherDed),
      description: `${memo || run.runNumber} — Payroll Deductions Payable`
    });
  }

  if (net.gt(0)) {
    lines.push({
      accountId: controlSettings.payrollPayableAccountId,
      debitAmount: '0.0000',
      creditAmount: toMoney4(net),
      description: `${memo || run.runNumber} — Net Salaries Payable`
    });
  }

  return lines;
}

function buildPayrollDisbursementGlLines({ run, controlSettings, bankGlAccountId, memo }) {
  const net = new Decimal(run.totalNetPay || 0);
  if (net.lte(0)) return [];

  const bankAcct = bankGlAccountId || controlSettings.disbursementBankGlAccountId;
  if (!bankAcct) {
    throw new ValidationError(
      'bankGlAccountId (or default disbursement bank GL account) is required to pay payroll.'
    );
  }

  return [
    {
      accountId: controlSettings.payrollPayableAccountId,
      debitAmount: toMoney4(net),
      creditAmount: '0.0000',
      description: `${memo || run.runNumber} — Payroll Settlement Debit`
    },
    {
      accountId: bankAcct,
      debitAmount: '0.0000',
      creditAmount: toMoney4(net),
      description: `${memo || run.runNumber} — Payroll Bank Disbursement`
    }
  ];
}

module.exports = {
  assertPayrollRerunAllowed,
  assertPayrollApprovalAllowed,
  assertPayrollPostAllowed,
  assertPayrollPayAllowed,
  assertPayrollReverseAllowed,
  buildPayrollAccrualGlLines,
  buildPayrollDisbursementGlLines
};
