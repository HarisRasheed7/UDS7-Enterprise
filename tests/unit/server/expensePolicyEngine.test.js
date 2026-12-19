'use strict';

const expenseDomain = require('../../../server/src/modules/expenses/domain');

describe('Phase 33 Expense Management Domain Engine (PKR & decimal.js)', () => {
  it('calculates mileage rates, tax breakdowns, and enforces receipt & category limits', () => {
    const categoriesById = new Map([
      [
        'cat-mileage',
        {
          id: 'cat-mileage',
          name: 'Local Mileage',
          category_type: 'MILEAGE',
          gl_account_id: 'gl-exp-travel',
          mileage_rate_per_km: '45.0000',
          default_tax_rate_pct: '0.00',
          max_amount_per_item: '10000.0000',
          max_monthly_amount: '25000.0000',
          requires_receipt: false,
          is_active: true
        }
      ],
      [
        'cat-meals',
        {
          id: 'cat-meals',
          name: 'Client Meals',
          category_type: 'MEALS',
          gl_account_id: 'gl-exp-meals',
          mileage_rate_per_km: null,
          default_tax_rate_pct: '10.00',
          max_amount_per_item: '8000.0000',
          max_monthly_amount: null,
          requires_receipt: true,
          is_active: true
        }
      ]
    ]);

    const costCentersById = new Map([
      [
        'cc-sales',
        {
          id: 'cc-sales',
          code: 'CC-SLS',
          name: 'Field Sales',
          budget_limit: '20000.0000',
          spent_amount: '5000.0000',
          is_active: true
        }
      ]
    ]);

    const calc = expenseDomain.buildCalculatedClaimLines({
      lines: [
        {
          expenseDate: '2026-12-10',
          categoryId: 'cat-mileage',
          costCenterId: 'cc-sales',
          description: 'Lahore client route 100km',
          isMileage: true,
          quantity: '100.0000'
        },
        {
          expenseDate: '2026-12-10',
          categoryId: 'cat-meals',
          costCenterId: 'cc-sales',
          description: 'Client lunch',
          quantity: '1.0000',
          unitPrice: '2000.0000',
          receiptReference: 'RCP-8841'
        }
      ],
      categoriesById,
      costCentersById,
      controlSettings: { require_receipt_above: '1000.0000', block_over_limit: true }
    });

    expect(calc.netAmount).toBe('6500.0000');
    expect(calc.taxAmount).toBe('200.0000');
    expect(calc.totalAmount).toBe('6700.0000');

    expect(() =>
      expenseDomain.buildCalculatedClaimLines({
        lines: [
          {
            expenseDate: '2026-12-10',
            categoryId: 'cat-meals',
            description: 'No receipt above threshold',
            quantity: '1',
            unitPrice: '1500.0000'
          }
        ],
        categoriesById,
        controlSettings: { require_receipt_above: '1000.0000', block_over_limit: true }
      })
    ).toThrow(/Receipt document or receipt reference is required/);

    expect(() =>
      expenseDomain.buildCalculatedClaimLines({
        lines: [
          {
            expenseDate: '2026-12-10',
            categoryId: 'cat-meals',
            costCenterId: 'cc-sales',
            description: 'Exceeds cost center remaining budget',
            quantity: '1',
            unitPrice: '15000.0000',
            receiptReference: 'RCP-BIG'
          }
        ],
        categoriesById,
        costCentersById,
        controlSettings: { require_receipt_above: '1000.0000', block_over_limit: true }
      })
    ).toThrow(/per-item cap|budget limit/);
  });

  it('enforces 3-way SoD (submitter != approver != reimburser) and controlled post-approval recall', () => {
    const claim = {
      claim_number: 'EXP-000001',
      status: 'SUBMITTED',
      submitted_by: 'u-submitter',
      created_by: 'u-submitter',
      requester_user_id: 'u-submitter'
    };

    expect(() => expenseDomain.assertClaimDecidable(claim, 'u-submitter', 'APPROVE')).toThrow(
      /Segregation of Duties/
    );
    expect(() => expenseDomain.assertClaimDecidable(claim, 'u-approver', 'APPROVE')).not.toThrow();

    const approvedClaim = {
      ...claim,
      status: 'APPROVED',
      approved_by: 'u-approver',
      reimbursable_amount: '6700.0000',
      reimbursed_amount: '0.0000'
    };

    expect(() => expenseDomain.assertClaimEditable(approvedClaim)).toThrow(
      /cannot be edited directly/
    );
    expect(() => expenseDomain.assertClaimRecallableForResubmit(approvedClaim)).not.toThrow();

    expect(() => expenseDomain.assertClaimReimbursable(approvedClaim, 'u-submitter')).toThrow(
      /submitter\/requester cannot release/
    );
    expect(() => expenseDomain.assertClaimReimbursable(approvedClaim, 'u-approver')).toThrow(
      /approver cannot release/
    );

    const payCheck = expenseDomain.assertClaimReimbursable(
      approvedClaim,
      'u-treasury',
      '4000.0000'
    );
    expect(payCheck).toEqual({
      payAmount: '4000.0000',
      newReimbursedAmount: '4000.0000',
      fullyReimbursed: false
    });
  });

  it('builds balanced GL posting lines and verifies zero-variance reconciliation math', () => {
    const glLines = expenseDomain.buildExpenseClaimPostingJournalLines({
      claim: {
        claim_number: 'EXP-000002',
        title: 'Field Trip',
        advance_applied_amount: '1500.0000',
        reimbursable_amount: '5200.0000'
      },
      lines: [
        { gl_account_id: 'gl-travel', net_amount: '4500.0000', tax_amount: '0.0000' },
        { gl_account_id: 'gl-meals', net_amount: '2000.0000', tax_amount: '200.0000' }
      ],
      controlSettings: {
        default_expense_account_id: 'gl-travel',
        tax_receivable_account_id: 'gl-tax',
        advances_account_id: 'gl-advances',
        expense_clearing_account_id: 'gl-clearing'
      }
    });

    const totalDr = glLines.reduce((s, l) => s + Number(l.debitAmount), 0);
    const totalCr = glLines.reduce((s, l) => s + Number(l.creditAmount), 0);
    expect(totalDr).toBe(6700);
    expect(totalCr).toBe(6700);

    const recon = expenseDomain.evaluateExpenseReconciliation({
      openClearingBalance: '5200.0000',
      glControlBalance: '5200.0000'
    });
    expect(recon.reconciled).toBe(true);
    expect(recon.variance).toBe('0.0000');
  });
});
