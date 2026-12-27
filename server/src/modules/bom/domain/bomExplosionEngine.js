'use strict';

const { formatMoney, formatQuantity, toDecimal } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');
const { assertRevisionEffectiveForDate, resolveBomUomFactor } = require('./bomValidationEngine');

function applyBomRounding(decValue, roundingMode = 'ROUND_4') {
  if (roundingMode === 'CEIL') {
    return decValue.ceil();
  }
  if (roundingMode === 'HALF_UP') {
    return decValue.toDecimalPlaces(0, 4);
  }
  return decValue.toDecimalPlaces(4, 4);
}

/**
 * Pure deterministic multi-level BOM explosion & PKR cost rollup engine.
 * Supports yield factors, component scrap %, UOM conversion, rounding modes,
 * phantom/sub-assembly traversal, cycle guards, and stock/substitute shortage diagnostics.
 */
function explodeBomStructure({
  rootHeader,
  rootRevision,
  targetQuantity = '1.0000',
  effectiveDate = new Date().toISOString().slice(0, 10),
  subBomByProductId = new Map(),
  productMetaById = new Map(),
  balancesByProduct = new Map(),
  uomConversions = [],
  allowObsolete = false,
  allowDraft = false,
  maxDepth = 15
}) {
  assertRevisionEffectiveForDate(rootRevision, effectiveDate, { allowObsolete, allowDraft });

  const treeNodes = [];
  const leafMap = new Map();
  let rolledUpTotalCostDec = toDecimal('0');

  function walk(header, revision, parentQtyDec, level, trail) {
    if (level > maxDepth) {
      throw new BusinessRuleError(`BOM explosion exceeded maximum nesting depth (${maxDepth}).`);
    }
    if (trail.has(header.productId)) {
      throw new BusinessRuleError(
        `Circular BOM explosion detected at product "${header.productSku || header.productId}".`
      );
    }

    const nextTrail = new Set(trail);
    nextTrail.add(header.productId);

    const baseQtyDec = toDecimal(header.baseQuantity || '1');
    const yieldDec = toDecimal(revision.yieldPct || '100').div(100);
    const yieldScale = yieldDec.gt(0) ? toDecimal('1').div(yieldDec) : toDecimal('1');
    const batchMultiplier = parentQtyDec.div(baseQtyDec).times(yieldScale);

    for (const line of revision.lines || []) {
      const compMeta = productMetaById.get(line.componentProductId) || {};
      const compBaseUomId = compMeta.defaultUomId || line.uomId;
      const uomFactor = resolveBomUomFactor({
        enteredUomId: line.uomId,
        productBaseUomId: compBaseUomId,
        conversions: uomConversions
      });

      const scrapMultiplier = toDecimal('1').plus(toDecimal(line.scrapFactorPct || '0').div(100));
      const rawLineQty = toDecimal(line.quantity).times(batchMultiplier).times(scrapMultiplier);
      const roundedEnteredQty = applyBomRounding(rawLineQty, line.roundingMode || 'ROUND_4');
      const requiredBaseQty = applyBomRounding(
        roundedEnteredQty.times(uomFactor),
        line.roundingMode || 'ROUND_4'
      );

      const subBom = subBomByProductId.get(line.componentProductId) || null;
      const nodeCostPerBase = toDecimal(
        balancesByProduct.get(line.componentProductId)?.valuationCost ||
          compMeta.standardCost ||
          line.componentStandardCost ||
          '0'
      );

      const treeNode = {
        level,
        lineNumber: line.lineNumber,
        componentProductId: line.componentProductId,
        componentSku: line.componentSku || compMeta.sku || null,
        componentName: line.componentName || compMeta.name || null,
        enteredUomId: line.uomId,
        uomCode: line.uomCode || null,
        baseUomId: compBaseUomId,
        requiredEnteredQty: formatQuantity(roundedEnteredQty),
        requiredBaseQty: formatQuantity(requiredBaseQty),
        scrapFactorPct: String(line.scrapFactorPct || '0.0000'),
        roundingMode: line.roundingMode || 'ROUND_4',
        isSubAssembly: Boolean(subBom),
        isPhantom: Boolean(line.isPhantom)
      };
      treeNodes.push(treeNode);

      if (subBom && subBom.revision) {
        assertRevisionEffectiveForDate(subBom.revision, effectiveDate, {
          allowObsolete,
          allowDraft
        });
        walk(subBom.header, subBom.revision, requiredBaseQty, level + 1, nextTrail);
      } else {
        const lineCostDec = requiredBaseQty.times(nodeCostPerBase);
        rolledUpTotalCostDec = rolledUpTotalCostDec.plus(lineCostDec);

        const existing = leafMap.get(line.componentProductId);
        if (existing) {
          existing.requiredQtyDec = existing.requiredQtyDec.plus(requiredBaseQty);
          existing.estimatedTotalCostDec = existing.estimatedTotalCostDec.plus(lineCostDec);
        } else {
          leafMap.set(line.componentProductId, {
            componentProductId: line.componentProductId,
            componentSku: line.componentSku || compMeta.sku || null,
            componentName: line.componentName || compMeta.name || null,
            uomId: compBaseUomId,
            uomCode: line.uomCode || null,
            unitCostDec: nodeCostPerBase,
            requiredQtyDec: requiredBaseQty,
            estimatedTotalCostDec: lineCostDec,
            substitutes: line.substitutes || []
          });
        }
      }
    }
  }

  const targetQtyDec = toDecimal(targetQuantity);
  walk(rootHeader, rootRevision, targetQtyDec, 1, new Set());

  const consolidatedComponents = [];
  let hasShortages = false;

  for (const item of leafMap.values()) {
    const bal = balancesByProduct.get(item.componentProductId) || {
      onHandQty: '0.0000',
      reservedQty: '0.0000'
    };
    const availDec = toDecimal(bal.onHandQty || '0').minus(toDecimal(bal.reservedQty || '0'));
    const safeAvailDec = availDec.gt(0) ? availDec : toDecimal('0');
    const shortageDec = item.requiredQtyDec.gt(safeAvailDec)
      ? item.requiredQtyDec.minus(safeAvailDec)
      : toDecimal('0');

    if (shortageDec.gt(0)) hasShortages = true;

    const substitutesSummary = (item.substitutes || []).map((s) => {
      const subBal = balancesByProduct.get(s.substituteProductId) || {
        onHandQty: '0.0000',
        reservedQty: '0.0000'
      };
      const subAvail = toDecimal(subBal.onHandQty || '0').minus(
        toDecimal(subBal.reservedQty || '0')
      );
      return {
        substituteProductId: s.substituteProductId,
        substituteSku: s.substituteSku || null,
        substituteName: s.substituteName || null,
        conversionRatio: String(s.conversionRatio || '1.000000'),
        priorityRank: s.priorityRank,
        availableQty: formatQuantity(subAvail.gt(0) ? subAvail : toDecimal('0'))
      };
    });

    consolidatedComponents.push({
      componentProductId: item.componentProductId,
      componentSku: item.componentSku,
      componentName: item.componentName,
      uomId: item.uomId,
      uomCode: item.uomCode,
      requiredQty: formatQuantity(item.requiredQtyDec),
      availableQty: formatQuantity(safeAvailDec),
      shortageQty: formatQuantity(shortageDec),
      unitCost: formatMoney(item.unitCostDec),
      estimatedTotalCost: formatMoney(item.estimatedTotalCostDec),
      substitutes: substitutesSummary
    });
  }

  const unitCostDec = targetQtyDec.gt(0) ? rolledUpTotalCostDec.div(targetQtyDec) : toDecimal('0');

  return {
    bomHeaderId: rootHeader.id,
    bomCode: rootHeader.bomCode,
    bomRevisionId: rootRevision.id,
    revisionCode: rootRevision.revisionCode,
    productId: rootHeader.productId,
    productSku: rootHeader.productSku || null,
    targetQuantity: formatQuantity(targetQtyDec),
    effectiveDate,
    currencyCode: rootHeader.currencyCode || 'PKR',
    estimatedUnitCost: formatMoney(unitCostDec),
    estimatedTotalCost: formatMoney(rolledUpTotalCostDec),
    hasShortages,
    treeNodes,
    consolidatedComponents
  };
}

module.exports = {
  applyBomRounding,
  explodeBomStructure
};
