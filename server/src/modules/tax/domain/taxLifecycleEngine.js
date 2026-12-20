'use strict';

const Decimal = require('decimal.js');
const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');
const { toMoney4 } = require('./taxCalculationEngine');

function assertExemptionApprovalTransition(exemption, actorUserId) {
  if (!['DRAFT', 'SUBMITTED'].includes(exemption.status)) {
    throw new BusinessRuleError(
      `Exemption ${exemption.certificateNumber} cannot be approved from status ${exemption.status}.`
    );
  }
  if (exemption.createdBy && actorUserId && exemption.createdBy === actorUserId) {
    throw new ForbiddenError(
      `Segregation of Duties (SOD_TAX_EXEMPTION_APPROVAL): creator cannot self-approve exemption ${exemption.certificateNumber}.`
    );
  }
}

function assertExemptionRevokeTransition(exemption) {
  if (!['DRAFT', 'SUBMITTED', 'APPROVED'].includes(exemption.status)) {
    throw new BusinessRuleError(
      `Exemption ${exemption.certificateNumber} is already ${exemption.status}.`
    );
  }
}

function assertTaxTransactionPostTransition(tx, actorUserId) {
  if (tx.status !== 'CALCULATED') {
    throw new BusinessRuleError(
      `Tax transaction ${tx.taxTxNumber} cannot be posted from status ${tx.status}.`
    );
  }
  if (tx.createdBy && actorUserId && tx.createdBy === actorUserId) {
    throw new ForbiddenError(
      `Segregation of Duties (SOD_TAX_POST_MAKER_CHECKER): preparer cannot self-post tax transaction ${tx.taxTxNumber}.`
    );
  }
}

function assertTaxTransactionReverseTransition(tx) {
  if (tx.status !== 'POSTED') {
    throw new BusinessRuleError(
      `Only POSTED tax transactions can be reversed; current status is ${tx.status}.`
    );
  }
}

function buildTaxPeriodSummary(transactions = []) {
  let outputBase = new Decimal(0);
  let outputTax = new Decimal(0);
  let inputBase = new Decimal(0);
  let inputTax = new Decimal(0);
  let withholdingTax = new Decimal(0);
  let adjustmentTax = new Decimal(0);
  let exemptTurnover = new Decimal(0);

  let postedCount = 0;
  let calculatedCount = 0;
  let reversedCount = 0;

  for (const tx of transactions) {
    if (tx.status === 'POSTED') postedCount += 1;
    else if (tx.status === 'CALCULATED') calculatedCount += 1;
    else if (tx.status === 'REVERSED') reversedCount += 1;

    // Exclude reversed evidence from net liability totals so statutory returns balance cleanly.
    if (tx.status === 'REVERSED') continue;

    const rate = new Decimal(tx.exchangeRate || 1);
    const baseFunc = new Decimal(tx.baseAmount || 0).mul(rate);
    const exemptFunc = new Decimal(tx.exemptAmount || 0).mul(rate);
    const taxFunc = new Decimal(tx.taxAmount || 0).mul(rate);
    const whtFunc = new Decimal(tx.withholdingAmount || 0).mul(rate);

    exemptTurnover = exemptTurnover.plus(exemptFunc);
    withholdingTax = withholdingTax.plus(whtFunc);

    if (tx.direction === 'OUTPUT_SALE') {
      outputBase = outputBase.plus(baseFunc);
      outputTax = outputTax.plus(taxFunc);
    } else if (tx.direction === 'INPUT_PURCHASE') {
      inputBase = inputBase.plus(baseFunc);
      inputTax = inputTax.plus(taxFunc);
    } else if (tx.direction === 'ADJUSTMENT') {
      adjustmentTax = adjustmentTax.plus(taxFunc);
    }
  }

  const netPayableTax = outputTax.sub(inputTax).plus(adjustmentTax).plus(withholdingTax);

  return {
    counts: {
      total: transactions.length,
      posted: postedCount,
      calculated: calculatedCount,
      reversed: reversedCount
    },
    outputTaxBase: toMoney4(outputBase),
    outputTax: toMoney4(outputTax),
    recoverableInputBase: toMoney4(inputBase),
    recoverableInputTax: toMoney4(inputTax),
    withholdingTax: toMoney4(withholdingTax),
    adjustmentTax: toMoney4(adjustmentTax),
    exemptTurnover: toMoney4(exemptTurnover),
    netPayableTax: toMoney4(netPayableTax)
  };
}

module.exports = {
  assertExemptionApprovalTransition,
  assertExemptionRevokeTransition,
  assertTaxTransactionPostTransition,
  assertTaxTransactionReverseTransition,
  buildTaxPeriodSummary
};
