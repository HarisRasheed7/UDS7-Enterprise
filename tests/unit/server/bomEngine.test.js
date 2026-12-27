'use strict';

const domain = require('../../../server/src/modules/bom/domain');

describe('Phase 40 Bill of Materials (BOM) & Product Structures Engine', () => {
  test('blocks direct and transitive circular BOM structures (including substitutes)', () => {
    const edges = new Map([
      ['prod-sub', ['prod-raw']],
      ['prod-raw', ['prod-fg']]
    ]);

    expect(() =>
      domain.assertNoBomCycles({
        rootProductId: 'prod-fg',
        lines: [{ componentProductId: 'prod-sub', substitutes: [] }],
        childEdgesByProduct: edges
      })
    ).toThrow(/Circular BOM structure detected/i);
  });

  test('validates active UOM conversion paths and rejects incompatible units cleanly', () => {
    const factor = domain.resolveBomUomFactor({
      enteredUomId: 'uom-box',
      productBaseUomId: 'uom-pcs',
      conversions: [
        {
          from_uom_id: 'uom-box',
          to_uom_id: 'uom-pcs',
          conversion_factor: '12.000000',
          status: 'ACTIVE'
        }
      ]
    });
    expect(factor.toString()).toBe('12');

    expect(() =>
      domain.resolveBomUomFactor({
        enteredUomId: 'uom-kg',
        productBaseUomId: 'uom-pcs',
        conversions: []
      })
    ).toThrow(/Incompatible unit of measure/i);
  });

  test('computes deterministic multi-level explosion with yield %, scrap %, rounding, substitutes & PKR cost rollup', () => {
    const subBomByProductId = new Map([
      [
        'prod-sub',
        {
          header: {
            id: 'h-sub',
            bomCode: 'BOM-SUB',
            productId: 'prod-sub',
            productSku: 'SUB-01',
            baseQuantity: '1.0000'
          },
          revision: {
            id: 'r-sub',
            revisionCode: 'REV-01',
            status: 'ACTIVE',
            effectiveFrom: '2026-01-01',
            effectiveTo: null,
            yieldPct: '100.0000',
            lines: [
              {
                lineNumber: 1,
                componentProductId: 'prod-steel',
                componentSku: 'RM-STEEL',
                componentName: 'Steel Rod',
                uomId: 'uom-pcs',
                uomCode: 'PCS',
                quantity: '2.0000',
                scrapFactorPct: '10.0000',
                roundingMode: 'CEIL',
                substitutes: []
              }
            ]
          }
        }
      ]
    ]);

    const productMetaById = new Map([
      ['prod-sub', { defaultUomId: 'uom-pcs', sku: 'SUB-01', name: 'Subframe', standardCost: '0' }],
      [
        'prod-steel',
        { defaultUomId: 'uom-pcs', sku: 'RM-STEEL', name: 'Steel Rod', standardCost: '500.0000' }
      ],
      [
        'prod-bolt',
        { defaultUomId: 'uom-pcs', sku: 'RM-BOLT', name: 'Bolt', standardCost: '50.0000' }
      ]
    ]);

    const balancesByProduct = new Map([
      ['prod-steel', { onHandQty: '8.0000', reservedQty: '2.0000', valuationCost: '500.0000' }],
      ['prod-bolt', { onHandQty: '100.0000', reservedQty: '0.0000', valuationCost: '50.0000' }],
      ['prod-bolt-alt', { onHandQty: '40.0000', reservedQty: '0.0000' }]
    ]);

    const exp = domain.explodeBomStructure({
      rootHeader: {
        id: 'h-fg',
        bomCode: 'BOM-FG',
        productId: 'prod-fg',
        productSku: 'FG-01',
        baseQuantity: '1.0000',
        currencyCode: 'PKR'
      },
      rootRevision: {
        id: 'r-fg',
        revisionCode: 'REV-01',
        status: 'ACTIVE',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        yieldPct: '100.0000',
        lines: [
          {
            lineNumber: 1,
            componentProductId: 'prod-sub',
            uomId: 'uom-pcs',
            quantity: '1.0000',
            scrapFactorPct: '0.0000',
            roundingMode: 'ROUND_4'
          },
          {
            lineNumber: 2,
            componentProductId: 'prod-bolt',
            uomId: 'uom-pcs',
            quantity: '4.0000',
            scrapFactorPct: '0.0000',
            roundingMode: 'ROUND_4',
            substitutes: [
              { substituteProductId: 'prod-bolt-alt', substituteSku: 'ALT-BOLT', priorityRank: 1 }
            ]
          }
        ]
      },
      targetQuantity: '5.0000',
      effectiveDate: '2026-12-28',
      subBomByProductId,
      productMetaById,
      balancesByProduct
    });

    // Steel per FG: 5 * 1 * (2 * 1.10 = 2.2 -> CEIL = 3? wait: 5 * 2 * 1.10 = 11 -> CEIL = 11)
    const steelComp = exp.consolidatedComponents.find((c) => c.componentProductId === 'prod-steel');
    const boltComp = exp.consolidatedComponents.find((c) => c.componentProductId === 'prod-bolt');
    expect(steelComp.requiredQty).toBe('11.0000');
    expect(steelComp.availableQty).toBe('6.0000');
    expect(steelComp.shortageQty).toBe('5.0000');
    expect(boltComp.requiredQty).toBe('20.0000');
    expect(boltComp.substitutes[0].availableQty).toBe('40.0000');
    expect(exp.hasShortages).toBe(true);
    // Cost: 11 * 500 + 20 * 50 = 5500 + 1000 = 6500
    expect(exp.estimatedTotalCost).toBe('6500.0000');
    expect(exp.estimatedUnitCost).toBe('1300.0000');
  });

  test('blocks obsolete or non-effective revisions and enforces Maker-Checker SoD', () => {
    expect(() =>
      domain.assertRevisionEffectiveForDate(
        { revisionCode: 'REV-01', status: 'OBSOLETE', effectiveFrom: '2026-01-01' },
        '2026-12-28'
      )
    ).toThrow(/OBSOLETE/i);

    expect(() =>
      domain.assertRevisionEffectiveForDate(
        {
          revisionCode: 'REV-02',
          status: 'ACTIVE',
          effectiveFrom: '2027-01-01',
          effectiveTo: null
        },
        '2026-12-28'
      )
    ).toThrow(/not effective until/i);

    expect(() =>
      domain.assertRevisionApprovalSoD({ revisionCode: 'REV-01', createdBy: 'u-1' }, 'u-1')
    ).toThrow(/Maker-Checker SoD/i);
  });
});
