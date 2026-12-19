'use strict';

const { ERROR_CODES } = require('../../../shared');
const budgetDomain = require('../../../server/src/modules/budgeting/domain');

describe('Phase 34 Budgeting & Cost Controls Domain Engine (PKR & decimal.js)', () => {
  it('validates allocation period bounds, calculates exact PKR totals, and enforces SoD on version approval', () => {
    const calc = budgetDomain.buildValidatedAllocations(
      [
        {
          glAccountId: 'gl-1',
          periodStartDate: '2026-01-01',
          periodEndDate: '2026-06-30',
          allocatedAmount: '150000.0000'
        },
        {
          glAccountId: 'gl-2',
          periodStartDate: '2026-07-01',
          periodEndDate: '2026-12-31',
          allocatedAmount: '250000.0000'
        }
      ],
      { budgetStartDate: '2026-01-01', budgetEndDate: '2026-12-31' }
    );
    expect(calc.totalAllocated).toBe('400000.0000');
    expect(calc.lines).toHaveLength(2);

    expect(() =>
      budgetDomain.buildValidatedAllocations(
        [{ periodStartDate: '2027-01-01', periodEndDate: '2027-01-31', allocatedAmount: '1000' }],
        { budgetStartDate: '2026-01-01', budgetEndDate: '2026-12-31' }
      )
    ).toThrow(/exceeds budget end/);

    const version = {
      version_number: 1,
      status: 'SUBMITTED',
      submitted_by: 'u-maker',
      created_by: 'u-maker'
    };
    expect(() => budgetDomain.assertVersionDecidable(version, 'u-maker', 'APPROVE')).toThrow(
      /Segregation of Duties/
    );
    expect(() =>
      budgetDomain.assertVersionDecidable(version, 'u-checker', 'APPROVE')
    ).not.toThrow();
  });

  it('evaluates explicit WARN, BLOCK (BUDGET_EXCEEDED), and NONE threshold policies without inference', () => {
    const noPolicy = budgetDomain.evaluateBudgetThreshold({
      allocatedAmount: '100000.0000',
      actualSpent: '120000.0000',
      candidateAmount: '10000.0000',
      policy: null
    });
    expect(noPolicy.enforcementMode).toBe('NONE');
    expect(noPolicy.policyOutcome).toBe('ALLOWED');

    const warnRes = budgetDomain.evaluateBudgetThreshold({
      allocatedAmount: '100000.0000',
      actualSpent: '60000.0000',
      committedAmount: '10000.0000',
      candidateAmount: '15000.0000',
      policy: { enforcement_mode: 'WARN', warning_threshold_pct: 80, block_threshold_pct: 100 }
    });
    expect(warnRes.utilizationPct).toBe(85);
    expect(warnRes.policyOutcome).toBe('WARNED');
    expect(warnRes.alertLevel).toBe('WARNING');

    let caught = null;
    try {
      budgetDomain.evaluateBudgetThreshold({
        allocatedAmount: '100000.0000',
        actualSpent: '80000.0000',
        committedAmount: '15000.0000',
        candidateAmount: '10000.0000',
        policy: { enforcement_mode: 'BLOCK', warning_threshold_pct: 80, block_threshold_pct: 100 }
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeTruthy();
    expect(caught.code).toBe(ERROR_CODES.BUDGET_EXCEEDED);
  });

  it('calculates reproducible Actual-vs-Budget variance and scenario forecast projections', () => {
    const variance = budgetDomain.buildActualVsBudgetVariance({
      budget: {
        id: 'b-1',
        budget_code: 'BDG-000001',
        name: 'Ops Budget',
        budget_type: 'ANNUAL',
        scope_type: 'ORGANIZATION',
        currency_code: 'PKR'
      },
      version: { id: 'v-1', version_number: 1, version_label: 'v1', status: 'ACTIVE' },
      allocations: [
        {
          id: 'a-1',
          line_number: 1,
          gl_account_id: 'gl-travel',
          gl_account_code: '6110',
          period_start_date: '2026-01-01',
          period_end_date: '2026-12-31',
          allocated_amount: '100000.0000'
        }
      ],
      glActualByAccount: new Map([['gl-travel', '85000.0000']]),
      commitmentsByAllocation: new Map([['a-1', '5000.0000']]),
      policy: { enforcement_mode: 'BLOCK', warning_threshold_pct: 80, block_threshold_pct: 100 }
    });

    expect(variance.summary.actualAmount).toBe('85000.0000');
    expect(variance.summary.committedAmount).toBe('5000.0000');
    expect(variance.summary.availableAmount).toBe('10000.0000');
    expect(variance.summary.absoluteVariance).toBe('-15000.0000');
    expect(variance.summary.utilizationPct).toBe(90);
    expect(variance.summary.alertLevel).toBe('WARNING');

    const proj = budgetDomain.computeForecastProjection({
      baselineTotal: '100000.0000',
      growthAdjustmentPct: 10,
      costAdjustmentPct: 5
    });
    expect(proj.projectedTotal).toBe('115500.0000');
    expect(proj.varianceVsBudget).toBe('15500.0000');
  });
});
