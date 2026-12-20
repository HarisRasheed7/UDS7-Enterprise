'use strict';

const Decimal = require('decimal.js');
const { BusinessRuleError, ValidationError } = require('../../../utils/errors');

const DECIMAL_ROUNDING_MAP = Object.freeze({
  HALF_UP: Decimal.ROUND_HALF_UP,
  HALF_EVEN: Decimal.ROUND_HALF_EVEN,
  CEIL: Decimal.ROUND_CEIL,
  FLOOR: Decimal.ROUND_FLOOR
});

function roundTaxDecimal(value, roundingMode = 'HALF_UP', roundingPrecision = 2) {
  const mode = DECIMAL_ROUNDING_MAP[roundingMode];
  if (mode === undefined) {
    throw new ValidationError(`Unsupported tax rounding mode: ${roundingMode}`);
  }
  const precision = Number(roundingPrecision);
  if (!Number.isInteger(precision) || precision < 0 || precision > 4) {
    throw new ValidationError(`Invalid tax rounding precision: ${roundingPrecision}`);
  }
  return new Decimal(value).toDecimalPlaces(precision, mode);
}

function toMoney4(value) {
  return new Decimal(value).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function normalizeDateString(dateVal) {
  if (!dateVal) return null;
  if (typeof dateVal === 'string') {
    return dateVal.slice(0, 10);
  }
  if (dateVal instanceof Date) {
    const y = dateVal.getFullYear();
    const m = String(dateVal.getMonth() + 1).padStart(2, '0');
    const d = String(dateVal.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(dateVal).slice(0, 10);
}

/**
 * Selects the effective tax rate version active on transactionDate without
 * losing historical versions that were later superseded.
 */
function resolveEffectiveRateVersion(rateVersions, transactionDate, taxCodeLabel = '') {
  const txDate = normalizeDateString(transactionDate);
  if (!txDate) {
    throw new ValidationError('transactionDate is required for effective tax rate lookup.');
  }
  const candidates = (rateVersions || [])
    .filter((v) => v && v.status !== 'ARCHIVED')
    .filter((v) => {
      const from = normalizeDateString(v.effectiveFrom || v.effective_from);
      const to = normalizeDateString(v.effectiveTo || v.effective_to);
      return Boolean(from) && from <= txDate && (!to || txDate <= to);
    })
    .sort((a, b) => {
      const verDiff =
        Number(b.versionNumber || b.version_number || 0) -
        Number(a.versionNumber || a.version_number || 0);
      if (verDiff !== 0) return verDiff;
      const fromA = normalizeDateString(a.effectiveFrom || a.effective_from);
      const fromB = normalizeDateString(b.effectiveFrom || b.effective_from);
      return fromB.localeCompare(fromA);
    });

  if (candidates.length === 0) {
    throw new BusinessRuleError(
      `No effective tax rate version found for tax code ${taxCodeLabel || 'selected'} on ${txDate}.`
    );
  }
  return candidates[0];
}

function validateApplicableExemption(exemption, transactionDate, taxCodeId) {
  if (!exemption) return null;
  if (exemption.status !== 'APPROVED') {
    throw new BusinessRuleError(
      `Tax exemption ${exemption.certificateNumber || exemption.id} is ${exemption.status}; only APPROVED exemptions can be applied.`
    );
  }
  const txDate = normalizeDateString(transactionDate);
  const from = normalizeDateString(exemption.effectiveFrom);
  const to = normalizeDateString(exemption.effectiveTo);
  if ((from && txDate < from) || (to && txDate > to)) {
    throw new BusinessRuleError(
      `Tax exemption ${exemption.certificateNumber || exemption.id} is not effective on ${txDate}.`
    );
  }
  if (exemption.taxCodeId && exemption.taxCodeId !== taxCodeId) {
    throw new BusinessRuleError(
      `Tax exemption ${exemption.certificateNumber || exemption.id} does not apply to tax code ${taxCodeId}.`
    );
  }
  return exemption;
}

function resolveTaxGlAccountId(taxCode, direction) {
  if (!taxCode) return null;
  if (taxCode.taxCategory === 'WITHHOLDING' || direction === 'WITHHOLDING') {
    return (
      taxCode.withholdingAccountId ||
      taxCode.outputTaxAccountId ||
      taxCode.inputTaxAccountId ||
      null
    );
  }
  if (direction === 'INPUT_PURCHASE') {
    return taxCode.inputTaxAccountId || null;
  }
  return taxCode.outputTaxAccountId || null;
}

/**
 * Computes deterministic tax breakdown for one tax code component on a base amount.
 */
function calculateTaxComponent({
  taxCode,
  rateVersion,
  baseAmount,
  transactionDate,
  direction = 'OUTPUT_SALE',
  isInclusiveOverride = null,
  exemption = null,
  compoundTaxAddition = '0.0000'
}) {
  if (!taxCode || !taxCode.isActive) {
    throw new BusinessRuleError(
      `Tax code ${(taxCode && taxCode.taxCode) || 'UNKNOWN'} is inactive or missing.`
    );
  }

  const activeRate =
    rateVersion ||
    resolveEffectiveRateVersion(taxCode.rateVersions, transactionDate, taxCode.taxCode);
  const validExemption = validateApplicableExemption(exemption, transactionDate, taxCode.id);

  const roundingMode = taxCode.roundingMode || 'HALF_UP';
  const roundingPrecision = Number(taxCode.roundingPrecision ?? 2);
  const isInclusive =
    typeof isInclusiveOverride === 'boolean'
      ? isInclusiveOverride
      : Boolean(activeRate.isInclusive);

  const isZeroCategory = taxCode.taxCategory === 'ZERO_RATED' || taxCode.taxCategory === 'EXEMPT';
  const ratePct = isZeroCategory ? new Decimal(0) : new Decimal(activeRate.ratePercent || 0);
  const exemptPct = validExemption
    ? new Decimal(validExemption.exemptionRatePct ?? 100)
    : new Decimal(0);
  const exemptFactor = exemptPct.div(100);
  const taxableFactor = new Decimal(1).sub(exemptFactor);

  const rawInputBase = new Decimal(baseAmount).plus(new Decimal(compoundTaxAddition || 0));
  if (rawInputBase.lte(0)) {
    throw new ValidationError('Taxable input base amount must be strictly positive.');
  }

  let computedBaseDecimal;
  let taxableDecimal;
  let exemptDecimal;
  let computedTaxDecimal;

  if (isInclusive) {
    // Inclusive amount contains net base + tax. Derive net first, then apply exemption factor.
    const divisor = new Decimal(1).plus(ratePct.div(100));
    const fullNet = roundTaxDecimal(rawInputBase.div(divisor), roundingMode, roundingPrecision);
    if (exemptFactor.gt(0)) {
      exemptDecimal = roundTaxDecimal(fullNet.mul(exemptFactor), roundingMode, roundingPrecision);
      taxableDecimal = fullNet.sub(exemptDecimal);
      computedTaxDecimal = roundTaxDecimal(
        taxableDecimal.mul(ratePct).div(100),
        roundingMode,
        roundingPrecision
      );
      computedBaseDecimal = fullNet;
    } else {
      computedBaseDecimal = fullNet;
      taxableDecimal = fullNet;
      exemptDecimal = new Decimal(0);
      computedTaxDecimal = roundTaxDecimal(
        rawInputBase.sub(fullNet),
        roundingMode,
        roundingPrecision
      );
    }
  } else {
    computedBaseDecimal = roundTaxDecimal(rawInputBase, roundingMode, roundingPrecision);
    exemptDecimal = roundTaxDecimal(
      computedBaseDecimal.mul(exemptFactor),
      roundingMode,
      roundingPrecision
    );
    taxableDecimal = computedBaseDecimal.sub(exemptDecimal);
    computedTaxDecimal = roundTaxDecimal(
      taxableDecimal.mul(ratePct).div(100),
      roundingMode,
      roundingPrecision
    );
  }

  const isWithholding = taxCode.taxCategory === 'WITHHOLDING' || direction === 'WITHHOLDING';
  const taxAmount = isWithholding ? new Decimal(0) : computedTaxDecimal;
  const withholdingAmount = isWithholding ? computedTaxDecimal : new Decimal(0);

  return {
    taxCodeId: taxCode.id,
    taxRateVersionId: activeRate.id,
    exemptionId: validExemption ? validExemption.id : null,
    taxCodeSnapshot: taxCode.taxCode,
    taxCategorySnapshot: taxCode.taxCategory,
    ratePercentSnapshot: ratePct.toFixed(6),
    isInclusiveSnapshot: isInclusive,
    roundingModeSnapshot: roundingMode,
    roundingPrecisionSnapshot: roundingPrecision,
    glAccountId: resolveTaxGlAccountId(taxCode, direction),
    baseAmount: toMoney4(computedBaseDecimal),
    taxableAmount: toMoney4(taxableDecimal),
    exemptAmount: toMoney4(exemptDecimal),
    taxAmount: toMoney4(taxAmount),
    withholdingAmount: toMoney4(withholdingAmount)
  };
}

/**
 * Evaluates all lines (single tax codes or multi-component compound tax groups)
 * and produces document totals that satisfy:
 *   baseAmount === taxableAmount + exemptAmount (single-tier)
 *   grossAmount === baseAmount + taxAmount - withholdingAmount
 */
function calculateTaxDocument({ transactionDate, direction = 'OUTPUT_SALE', resolvedLines = [] }) {
  if (!Array.isArray(resolvedLines) || resolvedLines.length === 0) {
    throw new ValidationError('At least one tax calculation line is required.');
  }

  const snapshotLines = [];
  let docBase = new Decimal(0);
  let docTaxable = new Decimal(0);
  let docExempt = new Decimal(0);
  let docTax = new Decimal(0);
  let docWithholding = new Decimal(0);

  let nextLineNumber = 1;

  for (const item of resolvedLines) {
    if (item.group && Array.isArray(item.groupItems)) {
      if (!item.group.isActive) {
        throw new BusinessRuleError(`Tax group ${item.group.groupCode} is inactive.`);
      }
      const activeItems = item.groupItems
        .filter((gi) => gi.isActive)
        .sort((a, b) => Number(a.sequenceNo) - Number(b.sequenceNo));

      if (activeItems.length === 0) {
        throw new BusinessRuleError(`Tax group ${item.group.groupCode} has no active components.`);
      }

      let groupPriorTax = new Decimal(0);
      let firstComponentBase = null;
      let firstComponentTaxable = null;
      let firstComponentExempt = null;

      for (const gi of activeItems) {
        const addition =
          gi.applyOn === 'COMPOUND_ON_PREVIOUS' ? groupPriorTax.toFixed(4) : '0.0000';
        const comp = calculateTaxComponent({
          taxCode: gi.taxCode,
          rateVersion: gi.rateVersion,
          baseAmount: item.baseAmount,
          transactionDate,
          direction,
          isInclusiveOverride: item.isInclusiveOverride,
          exemption: gi.exemption || item.exemption || null,
          compoundTaxAddition: addition
        });
        snapshotLines.push({
          lineNumber: nextLineNumber++,
          ...comp
        });
        if (firstComponentBase === null) {
          firstComponentBase = new Decimal(comp.baseAmount);
          firstComponentTaxable = new Decimal(comp.taxableAmount);
          firstComponentExempt = new Decimal(comp.exemptAmount);
        }
        groupPriorTax = groupPriorTax.plus(new Decimal(comp.taxAmount));
        docTax = docTax.plus(new Decimal(comp.taxAmount));
        docWithholding = docWithholding.plus(new Decimal(comp.withholdingAmount));
      }

      docBase = docBase.plus(firstComponentBase || 0);
      docTaxable = docTaxable.plus(firstComponentTaxable || 0);
      docExempt = docExempt.plus(firstComponentExempt || 0);
    } else {
      const comp = calculateTaxComponent({
        taxCode: item.taxCode,
        rateVersion: item.rateVersion,
        baseAmount: item.baseAmount,
        transactionDate,
        direction,
        isInclusiveOverride: item.isInclusiveOverride,
        exemption: item.exemption || null
      });
      snapshotLines.push({
        lineNumber: nextLineNumber++,
        ...comp
      });
      docBase = docBase.plus(new Decimal(comp.baseAmount));
      docTaxable = docTaxable.plus(new Decimal(comp.taxableAmount));
      docExempt = docExempt.plus(new Decimal(comp.exemptAmount));
      docTax = docTax.plus(new Decimal(comp.taxAmount));
      docWithholding = docWithholding.plus(new Decimal(comp.withholdingAmount));
    }
  }

  const docGross = docBase.plus(docTax).sub(docWithholding);

  return {
    baseAmount: toMoney4(docBase),
    taxableAmount: toMoney4(docTaxable),
    exemptAmount: toMoney4(docExempt),
    taxAmount: toMoney4(docTax),
    withholdingAmount: toMoney4(docWithholding),
    grossAmount: toMoney4(docGross),
    lines: snapshotLines
  };
}

/**
 * Builds balanced double-entry GL lines for a tax transaction when tax/withholding
 * amounts are non-zero. Returns [] for pure zero-tax / 100%-exempt entries.
 */
function buildTaxPostingGlLines({ tx, txLines, offsetAccountId, memo }) {
  const glLines = [];
  let offsetNetDebit = new Decimal(0); // positive => debit offset, negative => credit offset

  for (const line of txLines || []) {
    const taxAmt = new Decimal(line.taxAmount || 0);
    const whtAmt = new Decimal(line.withholdingAmount || 0);

    if (taxAmt.eq(0) && whtAmt.eq(0)) {
      continue;
    }
    if (!line.glAccountId) {
      throw new BusinessRuleError(
        `Tax code ${line.taxCodeSnapshot} is missing a configured GL account for direction ${tx.direction}.`
      );
    }

    if (taxAmt.gt(0)) {
      if (tx.direction === 'INPUT_PURCHASE') {
        glLines.push({
          accountId: line.glAccountId,
          debitAmount: toMoney4(taxAmt),
          creditAmount: '0.0000',
          description: `${memo || tx.taxTxNumber} — Input Tax (${line.taxCodeSnapshot})`
        });
        offsetNetDebit = offsetNetDebit.sub(taxAmt);
      } else {
        glLines.push({
          accountId: line.glAccountId,
          debitAmount: '0.0000',
          creditAmount: toMoney4(taxAmt),
          description: `${memo || tx.taxTxNumber} — Tax Liability (${line.taxCodeSnapshot})`
        });
        offsetNetDebit = offsetNetDebit.plus(taxAmt);
      }
    }

    if (whtAmt.gt(0)) {
      if (tx.direction === 'OUTPUT_SALE') {
        glLines.push({
          accountId: line.glAccountId,
          debitAmount: toMoney4(whtAmt),
          creditAmount: '0.0000',
          description: `${memo || tx.taxTxNumber} — Withholding Credit (${line.taxCodeSnapshot})`
        });
        offsetNetDebit = offsetNetDebit.sub(whtAmt);
      } else {
        glLines.push({
          accountId: line.glAccountId,
          debitAmount: '0.0000',
          creditAmount: toMoney4(whtAmt),
          description: `${memo || tx.taxTxNumber} — Withholding Payable (${line.taxCodeSnapshot})`
        });
        offsetNetDebit = offsetNetDebit.plus(whtAmt);
      }
    }
  }

  if (glLines.length === 0) {
    return [];
  }

  if (!offsetAccountId) {
    throw new ValidationError('offsetAccountId is required to post non-zero tax GL entries.');
  }

  if (offsetNetDebit.gt(0)) {
    glLines.push({
      accountId: offsetAccountId,
      debitAmount: toMoney4(offsetNetDebit),
      creditAmount: '0.0000',
      description: `${memo || tx.taxTxNumber} — Tax Control Offset`
    });
  } else if (offsetNetDebit.lt(0)) {
    glLines.push({
      accountId: offsetAccountId,
      debitAmount: '0.0000',
      creditAmount: toMoney4(offsetNetDebit.abs()),
      description: `${memo || tx.taxTxNumber} — Tax Control Offset`
    });
  }

  return glLines;
}

module.exports = {
  DECIMAL_ROUNDING_MAP,
  roundTaxDecimal,
  toMoney4,
  normalizeDateString,
  resolveEffectiveRateVersion,
  validateApplicableExemption,
  resolveTaxGlAccountId,
  calculateTaxComponent,
  calculateTaxDocument,
  buildTaxPostingGlLines
};
