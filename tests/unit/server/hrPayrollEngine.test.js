'use strict';

const hrPayrollDomain = require('../../../server/src/modules/hr-payroll/domain');

describe('Phase 38 Payroll Calculation, Loans, SoD & GL Domain Engine (PKR & decimal.js)', () => {
  it('computes gross-to-net PKR payslip with overtime multiplier, configured tax %, unpaid leave, and loan installment', () => {
    const payslip = hrPayrollDomain.calculateEmployeePayslip({
      employee: {
        id: 'emp-1',
        employeeCode: 'EMP-000001',
        fullName: 'Kamran Siddiq',
        bankIban: 'PK42MEZN000112233'
      },
      contract: {
        currencyCode: 'PKR',
        baseSalary: '130000.0000', // 130000 / (26*8) = 625/hr, 130000/26 = 5000/day
        allowancesAmount: '10000.0000'
      },
      structureItems: [
        {
          isActive: true,
          componentId: 'c1',
          componentCode: 'OT_15X',
          componentName: 'Overtime 1.5x',
          componentType: 'OVERTIME',
          calculationMethod: 'OVERTIME_MULTIPLIER',
          defaultValue: '1.5000'
        },
        {
          isActive: true,
          componentId: 'c2',
          componentCode: 'TAX_05',
          componentName: 'Configured Income Tax',
          componentType: 'TAX',
          calculationMethod: 'PERCENT_OF_GROSS',
          defaultValue: '10.0000'
        }
      ],
      timesheetLine: {
        overtimeHours: '4.0000', // 4 * 625 * 1.5 = 3750
        unpaidLeaveDays: '1.0000' // 5000 deduction from gross
      },
      activeLoan: {
        id: 'loan-1',
        loanNumber: 'PLN-000001',
        status: 'ACTIVE',
        remainingBalance: '30000.0000',
        installmentAmount: '10000.0000'
      },
      controlSettings: { workingDaysPerMonth: 26, hoursPerDay: 8, roundingMode: 'HALF_UP' }
    });

    // Gross = 130000 + 10000 + 3750 - 5000 = 138750
    // Tax = 10% of 138750 = 13875; Loan = 10000 => Net = 114875
    expect(payslip.overtimePay).toBe('3750.0000');
    expect(payslip.unpaidLeaveDeduction).toBe('5000.0000');
    expect(payslip.grossEarnings).toBe('138750.0000');
    expect(payslip.taxDeducted).toBe('13875.0000');
    expect(payslip.loanDeducted).toBe('10000.0000');
    expect(payslip.netPay).toBe('114875.0000');
  });

  it('recovers full remaining loan balance on termination settlements without overflowing net pay', () => {
    const finalSlip = hrPayrollDomain.calculateEmployeePayslip({
      employee: { id: 'emp-2', employeeCode: 'EMP-000002', fullName: 'Nadia Ali' },
      contract: { currencyCode: 'PKR', baseSalary: '50000.0000', allowancesAmount: '0.0000' },
      activeLoan: {
        id: 'loan-2',
        loanNumber: 'PLN-000002',
        status: 'ACTIVE',
        remainingBalance: '22000.0000',
        installmentAmount: '5000.0000'
      },
      adjustment: { terminationSeveranceAmount: '15000.0000' },
      isTerminationSettlement: true
    });

    expect(finalSlip.grossEarnings).toBe('65000.0000');
    expect(finalSlip.loanDeducted).toBe('22000.0000');
    expect(finalSlip.netPay).toBe('43000.0000');
    expect(finalSlip.isTerminationSettlement).toBe(true);
  });

  it('enforces SoD between payroll preparation, approval, and GL posting/payment and builds balanced GL lines', () => {
    expect(() =>
      hrPayrollDomain.assertPayrollApprovalAllowed(
        { runNumber: 'PRN-000001', status: 'CALCULATED', createdBy: 'u-hr', calculatedBy: 'u-hr' },
        'u-hr'
      )
    ).toThrow(/SOD_PAYROLL_CALC_APPROVAL/);

    expect(() =>
      hrPayrollDomain.assertPayrollPostAllowed(
        { runNumber: 'PRN-000001', status: 'APPROVED', createdBy: 'u-hr', calculatedBy: 'u-hr' },
        'u-hr'
      )
    ).toThrow(/SOD_PAYROLL_CALC_POST/);

    const glLines = hrPayrollDomain.buildPayrollAccrualGlLines({
      run: {
        runNumber: 'PRN-000001',
        totalGrossPay: '138750.0000',
        totalTaxWithheld: '13875.0000',
        totalLoanRecovered: '10000.0000',
        totalDeductions: '23875.0000',
        totalNetPay: '114875.0000'
      },
      controlSettings: {
        payrollExpenseAccountId: 'gl-exp',
        payrollPayableAccountId: 'gl-pay',
        taxWithheldAccountId: 'gl-tax',
        loanReceivableAccountId: 'gl-loan'
      }
    });

    const totalDr = glLines.reduce((s, l) => s + Number(l.debitAmount), 0);
    const totalCr = glLines.reduce((s, l) => s + Number(l.creditAmount), 0);
    expect(totalDr).toBe(138750);
    expect(totalCr).toBe(138750);
  });
});
