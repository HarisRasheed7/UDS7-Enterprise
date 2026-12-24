'use strict';

const Decimal = require('decimal.js');
const { BusinessRuleError, ValidationError } = require('../../../utils/errors');

function roundMoney(value, roundingMode = 'HALF_UP') {
  const rm = roundingMode === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP;
  // Standard payroll currency rounding to 2 decimals, serialized cleanly as NUMERIC(20,4).
  return new Decimal(value || 0).toDecimalPlaces(2, rm);
}

function toMoney4(value) {
  return new Decimal(value || 0).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function calculateEmployeePayslip({
  employee,
  contract,
  structureItems = [],
  timesheetLine = null,
  activeLoan = null,
  adjustment = null,
  controlSettings = {},
  isTerminationSettlement = false
}) {
  if (!employee) {
    throw new ValidationError('Employee record is required for payslip calculation.');
  }
  if (!contract) {
    throw new BusinessRuleError(
      `Employee ${employee.employeeCode} (${employee.fullName}) has no active compensation contract.`
    );
  }

  const roundingMode = controlSettings.roundingMode || 'HALF_UP';
  const workingDaysPerMonth = Number(controlSettings.workingDaysPerMonth || 26);
  const hoursPerDay = Number(controlSettings.hoursPerDay || 8);

  const baseSalary = new Decimal(contract.baseSalary || 0);
  const contractAllowances = new Decimal(contract.allowancesAmount || 0);
  const overtimeHours = new Decimal(timesheetLine ? timesheetLine.overtimeHours || 0 : 0);
  const unpaidLeaveDays = new Decimal(timesheetLine ? timesheetLine.unpaidLeaveDays || 0 : 0);

  const lines = [];
  let lineNo = 1;

  lines.push({
    lineNumber: lineNo++,
    componentId: null,
    componentCodeSnapshot: 'BASE_SALARY',
    componentNameSnapshot: 'Basic Salary',
    componentType: 'EARNING',
    amount: toMoney4(baseSalary),
    isDeduction: false
  });

  if (contractAllowances.gt(0)) {
    lines.push({
      lineNumber: lineNo++,
      componentId: null,
      componentCodeSnapshot: 'CONTRACT_ALLOWANCE',
      componentNameSnapshot: 'Contractual Allowances',
      componentType: 'ALLOWANCE',
      amount: toMoney4(contractAllowances),
      isDeduction: false
    });
  }

  const hourlyRate = baseSalary.div(new Decimal(workingDaysPerMonth).mul(hoursPerDay));
  const dailyRate = baseSalary.div(workingDaysPerMonth);
  const unpaidLeaveDeduction = roundMoney(dailyRate.mul(unpaidLeaveDays), roundingMode);

  let structureEarnings = new Decimal(0);
  let overtimePay = new Decimal(0);
  let bonusesTotal = new Decimal(0);

  const earningComponents = (structureItems || []).filter(
    (it) => it.isActive && ['EARNING', 'ALLOWANCE', 'BONUS', 'OVERTIME'].includes(it.componentType)
  );
  const deductionComponents = (structureItems || []).filter(
    (it) => it.isActive && ['DEDUCTION', 'TAX'].includes(it.componentType)
  );

  for (const item of earningComponents) {
    const val = new Decimal(item.overrideValue ?? item.defaultValue ?? 0);
    let compAmt = new Decimal(0);

    if (item.calculationMethod === 'FIXED_AMOUNT') {
      compAmt = roundMoney(val, roundingMode);
    } else if (item.calculationMethod === 'PERCENT_OF_BASE') {
      compAmt = roundMoney(baseSalary.mul(val).div(100), roundingMode);
    } else if (item.calculationMethod === 'OVERTIME_MULTIPLIER') {
      if (overtimeHours.gt(0)) {
        compAmt = roundMoney(overtimeHours.mul(hourlyRate).mul(val), roundingMode);
      }
    }

    if (compAmt.gt(0)) {
      structureEarnings = structureEarnings.plus(compAmt);
      if (item.componentType === 'OVERTIME') {
        overtimePay = overtimePay.plus(compAmt);
      } else if (item.componentType === 'BONUS') {
        bonusesTotal = bonusesTotal.plus(compAmt);
      }
      lines.push({
        lineNumber: lineNo++,
        componentId: item.componentId,
        componentCodeSnapshot: item.componentCode,
        componentNameSnapshot: item.componentName,
        componentType: item.componentType,
        amount: toMoney4(compAmt),
        isDeduction: false
      });
    }
  }

  const adjBonus = roundMoney(adjustment ? adjustment.bonusAmount || 0 : 0, roundingMode);
  if (adjBonus.gt(0)) {
    bonusesTotal = bonusesTotal.plus(adjBonus);
    lines.push({
      lineNumber: lineNo++,
      componentId: null,
      componentCodeSnapshot: 'ADJ_BONUS',
      componentNameSnapshot: 'Payroll Run Bonus / Incentive',
      componentType: 'BONUS',
      amount: toMoney4(adjBonus),
      isDeduction: false
    });
  }

  const severanceAmt = roundMoney(
    adjustment ? adjustment.terminationSeveranceAmount || 0 : 0,
    roundingMode
  );
  if (severanceAmt.gt(0)) {
    lines.push({
      lineNumber: lineNo++,
      componentId: null,
      componentCodeSnapshot: 'SEVERANCE',
      componentNameSnapshot: 'Final Termination Settlement / Gratuity',
      componentType: 'EARNING',
      amount: toMoney4(severanceAmt),
      isDeduction: false
    });
  }

  if (unpaidLeaveDeduction.gt(0)) {
    lines.push({
      lineNumber: lineNo++,
      componentId: null,
      componentCodeSnapshot: 'UNPAID_LEAVE_DED',
      componentNameSnapshot: 'Unpaid Leave Proration Deduction',
      componentType: 'DEDUCTION',
      amount: toMoney4(unpaidLeaveDeduction),
      isDeduction: true
    });
  }

  const rawGross = baseSalary
    .plus(contractAllowances)
    .plus(structureEarnings)
    .plus(adjBonus)
    .plus(severanceAmt)
    .sub(unpaidLeaveDeduction);
  const grossEarnings = Decimal.max(0, roundMoney(rawGross, roundingMode));

  let taxDeducted = new Decimal(0);
  let otherDeductions = new Decimal(0);

  for (const item of deductionComponents) {
    const val = new Decimal(item.overrideValue ?? item.defaultValue ?? 0);
    let dedAmt = new Decimal(0);

    if (item.calculationMethod === 'FIXED_AMOUNT') {
      dedAmt = roundMoney(val, roundingMode);
    } else if (item.calculationMethod === 'PERCENT_OF_BASE') {
      dedAmt = roundMoney(baseSalary.mul(val).div(100), roundingMode);
    } else if (item.calculationMethod === 'PERCENT_OF_GROSS') {
      dedAmt = roundMoney(grossEarnings.mul(val).div(100), roundingMode);
    }

    if (dedAmt.gt(0)) {
      if (item.componentType === 'TAX') {
        taxDeducted = taxDeducted.plus(dedAmt);
      } else {
        otherDeductions = otherDeductions.plus(dedAmt);
      }
      lines.push({
        lineNumber: lineNo++,
        componentId: item.componentId,
        componentCodeSnapshot: item.componentCode,
        componentNameSnapshot: item.componentName,
        componentType: item.componentType,
        amount: toMoney4(dedAmt),
        isDeduction: true
      });
    }
  }

  const adjDeduction = roundMoney(
    adjustment ? adjustment.additionalDeduction || 0 : 0,
    roundingMode
  );
  if (adjDeduction.gt(0)) {
    otherDeductions = otherDeductions.plus(adjDeduction);
    lines.push({
      lineNumber: lineNo++,
      componentId: null,
      componentCodeSnapshot: 'ADJ_DEDUCTION',
      componentNameSnapshot: 'Ad-Hoc Payroll Deduction',
      componentType: 'DEDUCTION',
      amount: toMoney4(adjDeduction),
      isDeduction: true
    });
  }

  let loanDeducted = new Decimal(0);
  let loanId = null;
  if (activeLoan && activeLoan.status === 'ACTIVE') {
    const remBal = new Decimal(activeLoan.remainingBalance || 0);
    const installment = new Decimal(activeLoan.installmentAmount || 0);
    const desiredRecovery = isTerminationSettlement ? remBal : Decimal.min(remBal, installment);
    const availablePay = Decimal.max(0, grossEarnings.sub(taxDeducted).sub(otherDeductions));
    loanDeducted = roundMoney(Decimal.min(desiredRecovery, availablePay), roundingMode);
    if (loanDeducted.gt(0)) {
      loanId = activeLoan.id;
      lines.push({
        lineNumber: lineNo++,
        componentId: null,
        componentCodeSnapshot: activeLoan.loanNumber,
        componentNameSnapshot: 'Employee Loan / Advance Recovery',
        componentType: 'DEDUCTION',
        amount: toMoney4(loanDeducted),
        isDeduction: true
      });
    }
  }

  const totalDeductions = taxDeducted.plus(otherDeductions).plus(loanDeducted);
  if (totalDeductions.gt(grossEarnings)) {
    throw new BusinessRuleError(
      `Deductions (${totalDeductions.toFixed(2)}) exceed gross earnings (${grossEarnings.toFixed(2)}) for ${employee.employeeCode}.`
    );
  }
  const netPay = grossEarnings.sub(totalDeductions);

  return {
    employeeId: employee.id,
    employeeCodeSnapshot: employee.employeeCode,
    employeeNameSnapshot: employee.fullName,
    bankIbanSnapshot: employee.bankIban || employee.bankAccountNumber || null,
    currencyCode: contract.currencyCode || controlSettings.currencyCode || 'PKR',
    baseSalarySnapshot: toMoney4(baseSalary),
    allowancesSnapshot: toMoney4(contractAllowances),
    overtimeHoursSnapshot: toMoney4(overtimeHours),
    unpaidLeaveDaysSnapshot: toMoney4(unpaidLeaveDays),
    overtimePay: toMoney4(overtimePay),
    bonusesTotal: toMoney4(bonusesTotal),
    unpaidLeaveDeduction: toMoney4(unpaidLeaveDeduction),
    grossEarnings: toMoney4(grossEarnings),
    otherDeductions: toMoney4(otherDeductions),
    taxDeducted: toMoney4(taxDeducted),
    loanDeducted: toMoney4(loanDeducted),
    loanId,
    totalDeductions: toMoney4(totalDeductions),
    netPay: toMoney4(netPay),
    isTerminationSettlement: Boolean(isTerminationSettlement),
    lines
  };
}

function summarizePayrollRun(payslips = []) {
  let gross = new Decimal(0);
  let tax = new Decimal(0);
  let loan = new Decimal(0);
  let deductions = new Decimal(0);
  let net = new Decimal(0);

  for (const ps of payslips) {
    gross = gross.plus(new Decimal(ps.grossEarnings || 0));
    tax = tax.plus(new Decimal(ps.taxDeducted || 0));
    loan = loan.plus(new Decimal(ps.loanDeducted || 0));
    deductions = deductions.plus(new Decimal(ps.totalDeductions || 0));
    net = net.plus(new Decimal(ps.netPay || 0));
  }

  return {
    totalEmployees: payslips.length,
    totalGrossPay: toMoney4(gross),
    totalDeductions: toMoney4(deductions),
    totalTaxWithheld: toMoney4(tax),
    totalLoanRecovered: toMoney4(loan),
    totalNetPay: toMoney4(net)
  };
}

module.exports = {
  roundMoney,
  toMoney4,
  calculateEmployeePayslip,
  summarizePayrollRun
};
