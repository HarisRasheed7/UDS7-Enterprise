'use strict';

const { ERROR_CODES, formatMoney, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError, ValidationError } = require('../../../utils/errors');

function toDateOnlyString(val) {
  if (!val) return new Date().toISOString().slice(0, 10);
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function buildValidatedAllocations(lines, { budgetStartDate, budgetEndDate } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new ValidationError('At least one budget allocation line is required.', [
      { field: 'lines', message: 'Provide one or more allocation lines.' }
    ]);
  }

  const startStr = budgetStartDate ? toDateOnlyString(budgetStartDate) : null;
  const endStr = budgetEndDate ? toDateOnlyString(budgetEndDate) : null;
  let totalAllocated = toDecimal('0');

  const normalized = lines.map((line, idx) => {
    const pStart = toDateOnlyString(line.periodStartDate);
    const pEnd = toDateOnlyString(line.periodEndDate);
    if (pEnd < pStart) {
      throw new ValidationError(`Allocation line ${idx + 1} end date cannot precede start date.`);
    }
    if (startStr && pStart < startStr) {
      throw new ValidationError(
        `Allocation line ${idx + 1} start date (${pStart}) falls before budget start (${startStr}).`
      );
    }
    if (endStr && pEnd > endStr) {
      throw new ValidationError(
        `Allocation line ${idx + 1} end date (${pEnd}) exceeds budget end (${endStr}).`
      );
    }
    const amt = toDecimal(line.allocatedAmount || '0');
    if (amt.lt(0)) {
      throw new ValidationError(`Allocation line ${idx + 1} amount cannot be negative.`);
    }
    totalAllocated = totalAllocated.plus(amt);

    return {
      lineNumber: idx + 1,
      glAccountId: line.glAccountId || null,
      fiscalPeriodId: line.fiscalPeriodId || null,
      departmentId: line.departmentId || null,
      costCenterId: line.costCenterId || null,
      projectCode: line.projectCode ? String(line.projectCode).trim() : null,
      periodStartDate: pStart,
      periodEndDate: pEnd,
      allocatedAmount: formatMoney(amt),
      notes: line.notes ? String(line.notes).trim() : null
    };
  });

  return {
    lines: normalized,
    totalAllocated: formatMoney(totalAllocated)
  };
}

function assertVersionEditable(version) {
  if (!['DRAFT', 'RETURNED'].includes(version.status)) {
    throw new BusinessRuleError(
      `Budget version v${version.version_number} in status ${version.status} is locked and cannot be edited directly; create a controlled revision instead.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
}

function assertVersionSubmittable(version) {
  if (!['DRAFT', 'RETURNED'].includes(version.status)) {
    throw new BusinessRuleError(
      `Budget version v${version.version_number} cannot be submitted from status ${version.status}.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
}

function assertVersionDecidable(version, actorUserId, decision) {
  if (version.status !== 'SUBMITTED') {
    throw new BusinessRuleError(
      `Budget version v${version.version_number} must be SUBMITTED before ${decision} (current: ${version.status}).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
  const creatorOrSubmitter = version.submitted_by || version.created_by;
  if (actorUserId && creatorOrSubmitter && String(creatorOrSubmitter) === String(actorUserId)) {
    throw new ForbiddenError(
      'Segregation of Duties violation: budget version creator/submitter cannot approve or decide their own budget version.',
      ERROR_CODES.SOD_VIOLATION
    );
  }
}

function assertVersionActivatable(version) {
  if (version.status !== 'APPROVED') {
    throw new BusinessRuleError(
      `Budget version v${version.version_number} must be APPROVED before activation (current: ${version.status}).`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
}

function computeForecastProjection({
  baselineTotal,
  growthAdjustmentPct = 0,
  costAdjustmentPct = 0
}) {
  const baseDec = toDecimal(baselineTotal || '0');
  const growthFactor = toDecimal('1').plus(toDecimal(growthAdjustmentPct || 0).dividedBy(100));
  const costFactor = toDecimal('1').plus(toDecimal(costAdjustmentPct || 0).dividedBy(100));
  let projected = baseDec.times(growthFactor).times(costFactor);
  if (projected.lt(0)) projected = toDecimal('0');
  const varianceVsBudget = projected.minus(baseDec);

  return {
    baselineTotal: formatMoney(baseDec),
    projectedTotal: formatMoney(projected),
    varianceVsBudget: formatMoney(varianceVsBudget)
  };
}

module.exports = {
  toDateOnlyString,
  buildValidatedAllocations,
  assertVersionEditable,
  assertVersionSubmittable,
  assertVersionDecidable,
  assertVersionActivatable,
  computeForecastProjection
};
