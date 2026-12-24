'use strict';

const PDFDocument = require('pdfkit');

function formatMoneyText(val, currencyCode = 'PKR') {
  const prefix = currencyCode === 'PKR' ? 'Rs ' : `${currencyCode} `;
  return `${prefix}${Number(val || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

/**
 * Generates an official binary PDF payslip from an immutable hr_payslips snapshot.
 */
function renderPayslipPdfBuffer(payslip, run) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks = [];

    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const cur = payslip.currencyCode || 'PKR';

    doc.fontSize(18).text('UDS7 Enterprise — Official Employee Payslip', { align: 'left' });
    doc.moveDown(0.3);
    doc
      .fontSize(10)
      .text(
        `Payslip #: ${payslip.payslipNumber}   |   Payroll Run: ${run ? run.runNumber : payslip.payrollRunId}`
      )
      .text(
        `Pay Period: ${run ? run.periodCode || run.payPeriodId : ''}   |   Status: ${run ? run.status : 'FINAL'}`
      );

    doc.moveDown(0.8);
    doc.fontSize(12).text('Employee Details', { underline: true });
    doc.fontSize(10).text(`Employee Code: ${payslip.employeeCodeSnapshot}`);
    doc.text(`Employee Name: ${payslip.employeeNameSnapshot}`);
    doc.text(`Bank IBAN / Account: ${payslip.bankIbanSnapshot || 'On File'}`);
    doc.text(
      `Overtime Hours: ${Number(payslip.overtimeHoursSnapshot).toFixed(2)}   |   Unpaid Leave Days: ${Number(payslip.unpaidLeaveDaysSnapshot).toFixed(2)}`
    );

    doc.moveDown(0.8);
    doc.fontSize(12).text('Earnings & Deductions Breakdown', { underline: true });
    doc.moveDown(0.3);

    for (const ln of payslip.lines || []) {
      const sign = ln.isDeduction ? '-' : '+';
      doc
        .fontSize(10)
        .text(
          `${ln.componentCodeSnapshot} — ${ln.componentNameSnapshot}: ${sign} ${formatMoneyText(ln.amount, cur)}`
        );
    }

    doc.moveDown(1);
    doc.fontSize(12).text('Totals Summary', { underline: true });
    doc.fontSize(10).text(`Gross Earnings: ${formatMoneyText(payslip.grossEarnings, cur)}`);
    doc.text(`Income Tax Deducted: ${formatMoneyText(payslip.taxDeducted, cur)}`);
    doc.text(`Loan / Advance Recovery: ${formatMoneyText(payslip.loanDeducted, cur)}`);
    doc.text(`Total Deductions: ${formatMoneyText(payslip.totalDeductions, cur)}`);
    doc.moveDown(0.4);
    doc.fontSize(13).text(`NET PAYABLE: ${formatMoneyText(payslip.netPay, cur)}`);

    doc.end();
  });
}

module.exports = { renderPayslipPdfBuffer };
