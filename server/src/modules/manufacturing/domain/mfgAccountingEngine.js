'use strict';

const { formatMoney, toDecimal } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');

function assertControlSettingsConfigured(controlSettings) {
  if (
    !controlSettings ||
    !controlSettings.rawMaterialAccountId ||
    !controlSettings.wipAccountId ||
    !controlSettings.finishedGoodsAccountId
  ) {
    throw new BusinessRuleError(
      'Manufacturing GL control settings (Raw Material, WIP, Finished Goods accounts) must be configured before posting accounting entries.'
    );
  }
}

function buildMaterialIssueGlLines({ order, controlSettings, issuedTotalCost, memo = null }) {
  const amtDec = toDecimal(issuedTotalCost || '0');
  if (amtDec.lte(0) || !controlSettings?.autoPostGl) {
    return [];
  }
  assertControlSettingsConfigured(controlSettings);

  const amount = formatMoney(amtDec);
  const label = memo || `Material Issue to WIP (${order.moNumber})`;
  return [
    {
      accountId: controlSettings.wipAccountId,
      debitAmount: amount,
      creditAmount: '0.0000',
      description: label
    },
    {
      accountId: controlSettings.rawMaterialAccountId,
      debitAmount: '0.0000',
      creditAmount: amount,
      description: label
    }
  ];
}

function buildMaterialReturnGlLines({ order, controlSettings, returnedTotalCost, memo = null }) {
  const amtDec = toDecimal(returnedTotalCost || '0');
  if (amtDec.lte(0) || !controlSettings?.autoPostGl) {
    return [];
  }
  assertControlSettingsConfigured(controlSettings);

  const amount = formatMoney(amtDec);
  const label = memo || `Material Return from WIP (${order.moNumber})`;
  return [
    {
      accountId: controlSettings.rawMaterialAccountId,
      debitAmount: amount,
      creditAmount: '0.0000',
      description: label
    },
    {
      accountId: controlSettings.wipAccountId,
      debitAmount: '0.0000',
      creditAmount: amount,
      description: label
    }
  ];
}

function buildCompletionGlLines({
  order,
  controlSettings,
  finishedGoodsTotalCost,
  scrapCost = '0.0000',
  overheadAbsorbed = '0.0000',
  memo = null
}) {
  const fgDec = toDecimal(finishedGoodsTotalCost || '0');
  const scrapDec = toDecimal(scrapCost || '0');
  const overheadDec = toDecimal(overheadAbsorbed || '0');
  const totalDebitDec = fgDec.plus(scrapDec);

  if (totalDebitDec.lte(0) || !controlSettings?.autoPostGl) {
    return [];
  }
  assertControlSettingsConfigured(controlSettings);

  const wipCreditDec = totalDebitDec.minus(overheadDec);
  if (wipCreditDec.lt(0)) {
    throw new BusinessRuleError(
      'Manufacturing completion WIP credit cannot be negative against absorbed overhead.'
    );
  }

  const label = memo || `Production Output Completion (${order.moNumber})`;
  const lines = [];

  if (fgDec.gt(0)) {
    lines.push({
      accountId: controlSettings.finishedGoodsAccountId,
      debitAmount: formatMoney(fgDec),
      creditAmount: '0.0000',
      description: label
    });
  }
  if (scrapDec.gt(0)) {
    lines.push({
      accountId: controlSettings.scrapVarianceAccountId || controlSettings.wipAccountId,
      debitAmount: formatMoney(scrapDec),
      creditAmount: '0.0000',
      description: `Production Scrap / Wastage Variance (${order.moNumber})`
    });
  }
  if (wipCreditDec.gt(0)) {
    lines.push({
      accountId: controlSettings.wipAccountId,
      debitAmount: '0.0000',
      creditAmount: formatMoney(wipCreditDec),
      description: `WIP Relief (${order.moNumber})`
    });
  }
  if (overheadDec.gt(0)) {
    lines.push({
      accountId: controlSettings.overheadAbsorptionAccountId || controlSettings.wipAccountId,
      debitAmount: '0.0000',
      creditAmount: formatMoney(overheadDec),
      description: `Work Center Overhead Absorption (${order.moNumber})`
    });
  }

  return lines;
}

module.exports = {
  buildMaterialIssueGlLines,
  buildMaterialReturnGlLines,
  buildCompletionGlLines
};
