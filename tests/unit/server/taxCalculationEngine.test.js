'use strict';

const taxDomain = require('../../../server/src/modules/tax/domain');

describe('Phase 35 Tax Configuration & Processing Domain Engine (PKR & decimal.js)', () => {
  it('supports configurable HALF_UP, HALF_EVEN, CEIL, and FLOOR rounding and inclusive vs exclusive extraction', () => {
    // HALF_UP vs HALF_EVEN on 10.005 -> 10.01 vs 10.00
    expect(taxDomain.roundTaxDecimal('10.005', 'HALF_UP', 2).toFixed(2)).toBe('10.01');
    expect(taxDomain.roundTaxDecimal('10.005', 'HALF_EVEN', 2).toFixed(2)).toBe('10.00');
    expect(taxDomain.roundTaxDecimal('10.001', 'CEIL', 2).toFixed(2)).toBe('10.01');
    expect(taxDomain.roundTaxDecimal('10.009', 'FLOOR', 2).toFixed(2)).toBe('10.00');

    const taxCodeExclusive = {
      id: 'tc-18',
      taxCode: 'GST-18',
      taxCategory: 'GST_VAT',
      roundingMode: 'HALF_UP',
      roundingPrecision: 2,
      isActive: true,
      outputTaxAccountId: 'gl-out',
      inputTaxAccountId: 'gl-in',
      rateVersions: [
        {
          id: 'rv-1',
          versionNumber: 1,
          ratePercent: '18.000000',
          effectiveFrom: '2026-01-01',
          effectiveTo: null,
          isInclusive: false,
          status: 'ACTIVE'
        }
      ]
    };

    const exclusive = taxDomain.calculateTaxDocument({
      transactionDate: '2026-06-15',
      direction: 'OUTPUT_SALE',
      resolvedLines: [{ taxCode: taxCodeExclusive, baseAmount: '1000.0000' }]
    });
    expect(exclusive.baseAmount).toBe('1000.0000');
    expect(exclusive.taxableAmount).toBe('1000.0000');
    expect(exclusive.taxAmount).toBe('180.0000');
    expect(exclusive.grossAmount).toBe('1180.0000');

    const inclusive = taxDomain.calculateTaxDocument({
      transactionDate: '2026-06-15',
      direction: 'OUTPUT_SALE',
      resolvedLines: [
        { taxCode: taxCodeExclusive, baseAmount: '1180.0000', isInclusiveOverride: true }
      ]
    });
    expect(inclusive.baseAmount).toBe('1000.0000');
    expect(inclusive.taxAmount).toBe('180.0000');
    expect(inclusive.grossAmount).toBe('1180.0000');
  });

  it('resolves historical superseded rate versions accurately and computes compound multi-component groups', () => {
    const gstCode = {
      id: 'tc-gst',
      taxCode: 'GST',
      taxCategory: 'GST_VAT',
      roundingMode: 'HALF_UP',
      roundingPrecision: 2,
      isActive: true,
      outputTaxAccountId: 'gl-gst',
      rateVersions: [
        {
          id: 'rv-2',
          versionNumber: 2,
          ratePercent: '15.000000',
          effectiveFrom: '2026-07-01',
          effectiveTo: null,
          isInclusive: false,
          status: 'ACTIVE'
        },
        {
          id: 'rv-1',
          versionNumber: 1,
          ratePercent: '18.000000',
          effectiveFrom: '2026-01-01',
          effectiveTo: '2026-06-30',
          isInclusive: false,
          status: 'SUPERSEDED'
        }
      ]
    };
    const cessCode = {
      id: 'tc-cess',
      taxCode: 'CESS-10',
      taxCategory: 'SURCHARGE',
      roundingMode: 'HALF_UP',
      roundingPrecision: 2,
      isActive: true,
      outputTaxAccountId: 'gl-cess',
      rateVersions: [
        {
          id: 'rv-c1',
          versionNumber: 1,
          ratePercent: '10.000000',
          effectiveFrom: '2026-01-01',
          effectiveTo: null,
          isInclusive: false,
          status: 'ACTIVE'
        }
      ]
    };

    const compoundRes = taxDomain.calculateTaxDocument({
      transactionDate: '2026-06-15',
      direction: 'OUTPUT_SALE',
      resolvedLines: [
        {
          baseAmount: '1000.0000',
          group: { id: 'grp-1', groupCode: 'GST-CESS', isActive: true },
          groupItems: [
            { sequenceNo: 1, applyOn: 'BASE', isActive: true, taxCode: gstCode },
            { sequenceNo: 2, applyOn: 'COMPOUND_ON_PREVIOUS', isActive: true, taxCode: cessCode }
          ]
        }
      ]
    });

    // Historical rate on 2026-06-15 resolves v1 (18% => 180.00), then 10% cess on (1000+180) => 118.00
    expect(compoundRes.lines).toHaveLength(2);
    expect(compoundRes.lines[0].taxRateVersionId).toBe('rv-1');
    expect(compoundRes.lines[0].taxAmount).toBe('180.0000');
    expect(compoundRes.lines[1].taxAmount).toBe('118.0000');
    expect(compoundRes.taxAmount).toBe('298.0000');
    expect(compoundRes.grossAmount).toBe('1298.0000');

    expect(() =>
      taxDomain.resolveEffectiveRateVersion(gstCode.rateVersions, '2025-01-01', 'GST')
    ).toThrow(/No effective tax rate version/);
  });

  it('applies exemptions, splits withholding, enforces SoD transitions, builds balanced GL lines, and summarizes liabilities', () => {
    const whtCode = {
      id: 'tc-wht',
      taxCode: 'WHT-05',
      taxCategory: 'WITHHOLDING',
      roundingMode: 'HALF_UP',
      roundingPrecision: 2,
      isActive: true,
      withholdingAccountId: 'gl-wht',
      rateVersions: [
        {
          id: 'rv-w1',
          versionNumber: 1,
          ratePercent: '5.000000',
          effectiveFrom: '2026-01-01',
          effectiveTo: null,
          isInclusive: false,
          status: 'ACTIVE'
        }
      ]
    };

    const partialExemption = {
      id: 'ex-1',
      certificateNumber: 'EX-50',
      status: 'APPROVED',
      exemptionRatePct: '50.00',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-12-31',
      taxCodeId: 'tc-wht'
    };

    const whtCalc = taxDomain.calculateTaxDocument({
      transactionDate: '2026-06-15',
      direction: 'INPUT_PURCHASE',
      resolvedLines: [{ taxCode: whtCode, baseAmount: '1000.0000', exemption: partialExemption }]
    });
    expect(whtCalc.exemptAmount).toBe('500.0000');
    expect(whtCalc.taxableAmount).toBe('500.0000');
    expect(whtCalc.taxAmount).toBe('0.0000');
    expect(whtCalc.withholdingAmount).toBe('25.0000');
    expect(whtCalc.grossAmount).toBe('975.0000');

    const glLines = taxDomain.buildTaxPostingGlLines({
      tx: { taxTxNumber: 'TAX-000001', direction: 'INPUT_PURCHASE' },
      txLines: whtCalc.lines,
      offsetAccountId: 'gl-ap'
    });
    expect(glLines).toHaveLength(2);
    expect(glLines[0].creditAmount).toBe('25.0000');
    expect(glLines[1].debitAmount).toBe('25.0000');

    expect(() =>
      taxDomain.assertExemptionApprovalTransition(
        { certificateNumber: 'EX-1', status: 'SUBMITTED', createdBy: 'u-1' },
        'u-1'
      )
    ).toThrow(/SOD_TAX_EXEMPTION_APPROVAL/);

    expect(() =>
      taxDomain.assertTaxTransactionPostTransition(
        { taxTxNumber: 'TAX-1', status: 'CALCULATED', createdBy: 'u-1' },
        'u-1'
      )
    ).toThrow(/SOD_TAX_POST_MAKER_CHECKER/);

    const summary = taxDomain.buildTaxPeriodSummary([
      {
        status: 'POSTED',
        direction: 'OUTPUT_SALE',
        exchangeRate: '1',
        baseAmount: '1000.0000',
        exemptAmount: '0.0000',
        taxAmount: '180.0000',
        withholdingAmount: '0.0000'
      },
      {
        status: 'POSTED',
        direction: 'INPUT_PURCHASE',
        exchangeRate: '1',
        baseAmount: '500.0000',
        exemptAmount: '0.0000',
        taxAmount: '90.0000',
        withholdingAmount: '25.0000'
      },
      {
        status: 'REVERSED',
        direction: 'OUTPUT_SALE',
        exchangeRate: '1',
        baseAmount: '9999.0000',
        exemptAmount: '0.0000',
        taxAmount: '1800.0000',
        withholdingAmount: '0.0000'
      }
    ]);
    expect(summary.outputTax).toBe('180.0000');
    expect(summary.recoverableInputTax).toBe('90.0000');
    expect(summary.withholdingTax).toBe('25.0000');
    expect(summary.netPayableTax).toBe('115.0000');
  });
});
