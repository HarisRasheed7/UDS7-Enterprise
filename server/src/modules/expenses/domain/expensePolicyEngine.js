'use strict';

const { ERROR_CODES, formatMoney, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ValidationError } = require('../../../utils/errors');

function assertGlAccountValidForExpense(account, expectedType = null) {
  if (!account) {
    throw new ValidationError('Referenced General Ledger account was not found.', [
      { field: 'glAccountId', message: 'Invalid General Ledger account.' }
    ]);
  }
  if (account.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `GL account ${account.account_code} (${account.name}) is ${account.status}.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
  if (expectedType && account.account_type !== expectedType) {
    throw new BusinessRuleError(
      `GL account ${account.account_code} must have account type ${expectedType} (received ${account.account_type}).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
}

function buildCalculatedClaimLines({
  lines,
  categoriesById,
  costCentersById = new Map(),
  controlSettings = null,
  monthlySpendByCategory = new Map(),
  existingCostCenterSpend = new Map()
}) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new ValidationError('At least one expense claim line is required.', [
      { field: 'lines', message: 'Provide one or more expense lines.' }
    ]);
  }

  let totalNet = toDecimal('0');
  let totalTax = toDecimal('0');
  let totalGross = toDecimal('0');

  const categoryRunTotals = new Map();
  const costCenterRunTotals = new Map();
  const receiptAbove = controlSettings
    ? toDecimal(controlSettings.require_receipt_above || '0')
    : toDecimal('1000');
  const blockOverLimit = controlSettings ? controlSettings.block_over_limit !== false : true;
  const policyWarnings = [];

  const calculatedLines = lines.map((line, idx) => {
    const category = categoriesById.get(line.categoryId);
    if (!category || !category.is_active) {
      throw new ValidationError(`Expense category at line ${idx + 1} is invalid or inactive.`, [
        { field: `lines.${idx}.categoryId`, message: 'Active expense category required.' }
      ]);
    }

    const qty = toDecimal(line.quantity || '1');
    if (qty.lte(0)) {
      throw new ValidationError(`Quantity at line ${idx + 1} must be strictly positive.`);
    }

    let unitPriceDec;
    if (line.isMileage || category.category_type === 'MILEAGE') {
      if (line.unitPrice !== undefined && line.unitPrice !== null) {
        unitPriceDec = toDecimal(line.unitPrice);
      } else if (
        category.mileage_rate_per_km !== null &&
        category.mileage_rate_per_km !== undefined
      ) {
        unitPriceDec = toDecimal(category.mileage_rate_per_km);
      } else {
        throw new ValidationError(
          `Mileage rate or explicit unit price is required at line ${idx + 1}.`
        );
      }
    } else {
      if (line.unitPrice === undefined || line.unitPrice === null) {
        throw new ValidationError(`Unit price is required at line ${idx + 1}.`);
      }
      unitPriceDec = toDecimal(line.unitPrice);
    }

    if (unitPriceDec.lt(0)) {
      throw new ValidationError(`Unit price at line ${idx + 1} cannot be negative.`);
    }

    const netDec = qty.times(unitPriceDec);
    const effectiveTaxPct =
      line.taxRatePct !== undefined && line.taxRatePct !== null
        ? Number(line.taxRatePct)
        : Number(category.default_tax_rate_pct || 0);

    let taxDec;
    if (line.taxAmount !== undefined && line.taxAmount !== null) {
      taxDec = toDecimal(line.taxAmount);
    } else {
      taxDec = netDec.times(effectiveTaxPct).dividedBy(100);
    }
    const lineTotalDec = netDec.plus(taxDec);

    const hasReceipt = Boolean(
      line.receiptDocumentId || String(line.receiptReference || '').trim()
    );
    if (category.requires_receipt && lineTotalDec.gt(receiptAbove) && !hasReceipt) {
      throw new BusinessRuleError(
        `Receipt document or receipt reference is required for line ${idx + 1} (${category.name}) above ${formatMoney(receiptAbove)}.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }

    if (
      category.max_amount_per_item !== null &&
      category.max_amount_per_item !== undefined &&
      lineTotalDec.gt(toDecimal(category.max_amount_per_item))
    ) {
      const msg = `Line ${idx + 1} total (${formatMoney(lineTotalDec)}) exceeds per-item cap (${formatMoney(category.max_amount_per_item)}) for category ${category.name}.`;
      if (blockOverLimit) {
        throw new BusinessRuleError(msg, ERROR_CODES.BUSINESS_RULE_VIOLATION);
      }
      policyWarnings.push(msg);
    }

    const prevCatMonth = toDecimal(monthlySpendByCategory.get(category.id) || '0');
    const runCatTotal = (categoryRunTotals.get(category.id) || toDecimal('0')).plus(lineTotalDec);
    categoryRunTotals.set(category.id, runCatTotal);
    if (
      category.max_monthly_amount !== null &&
      category.max_monthly_amount !== undefined &&
      prevCatMonth.plus(runCatTotal).gt(toDecimal(category.max_monthly_amount))
    ) {
      const msg = `Category ${category.name} monthly spend (${formatMoney(prevCatMonth.plus(runCatTotal))}) exceeds monthly limit (${formatMoney(category.max_monthly_amount)}).`;
      if (blockOverLimit) {
        throw new BusinessRuleError(msg, ERROR_CODES.BUSINESS_RULE_VIOLATION);
      }
      policyWarnings.push(msg);
    }

    const resolvedCostCenterId = line.costCenterId || null;
    if (resolvedCostCenterId) {
      const cc = costCentersById.get(resolvedCostCenterId);
      if (!cc || !cc.is_active) {
        throw new ValidationError(`Cost center at line ${idx + 1} is invalid or inactive.`);
      }
      const nextCcRun = (costCenterRunTotals.get(cc.id) || toDecimal('0')).plus(lineTotalDec);
      costCenterRunTotals.set(cc.id, nextCcRun);
      const prevCcSpent = toDecimal(existingCostCenterSpend.get(cc.id) ?? cc.spent_amount ?? '0');
      if (
        cc.budget_limit !== null &&
        cc.budget_limit !== undefined &&
        prevCcSpent.plus(nextCcRun).gt(toDecimal(cc.budget_limit))
      ) {
        const msg = `Cost center ${cc.code} (${cc.name}) projected spend (${formatMoney(prevCcSpent.plus(nextCcRun))}) exceeds budget limit (${formatMoney(cc.budget_limit)}).`;
        if (blockOverLimit) {
          throw new BusinessRuleError(msg, ERROR_CODES.BUSINESS_RULE_VIOLATION);
        }
        policyWarnings.push(msg);
      }
    }

    totalNet = totalNet.plus(netDec);
    totalTax = totalTax.plus(taxDec);
    totalGross = totalGross.plus(lineTotalDec);

    return {
      lineNumber: idx + 1,
      expenseDate: line.expenseDate,
      categoryId: category.id,
      costCenterId: resolvedCostCenterId,
      glAccountId: line.glAccountId || category.gl_account_id,
      description: line.description.trim(),
      merchantName: line.merchantName ? line.merchantName.trim() : null,
      isMileage: Boolean(line.isMileage || category.category_type === 'MILEAGE'),
      quantity: formatMoney(qty),
      unitPrice: formatMoney(unitPriceDec),
      netAmount: formatMoney(netDec),
      taxRatePct: Number(effectiveTaxPct.toFixed(2)),
      taxAmount: formatMoney(taxDec),
      totalAmount: formatMoney(lineTotalDec),
      receiptDocumentId: line.receiptDocumentId || null,
      receiptReference: line.receiptReference ? line.receiptReference.trim() : null,
      projectCode: line.projectCode ? line.projectCode.trim() : null
    };
  });

  return {
    lines: calculatedLines,
    netAmount: formatMoney(totalNet),
    taxAmount: formatMoney(totalTax),
    totalAmount: formatMoney(totalGross),
    costCenterTotals: costCenterRunTotals,
    policyWarnings
  };
}

module.exports = {
  assertGlAccountValidForExpense,
  buildCalculatedClaimLines
};
