'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const {
  createDbPool,
  closeDbPool,
  withTenantTransaction,
  withTransaction
} = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 33 Live PostgreSQL Expense Management, Reimbursements & GL Control', () => {
  let pool;
  let testConfig;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '12',
      TEST_DATABASE_URL: envConfig.TEST_DATABASE_URL || process.env.TEST_DATABASE_URL
    });
    pool = createDbPool(testConfig);
    await migrateUp(pool);
  });

  afterAll(async () => {
    if (pool && createdUserIds.length > 0) {
      await withTransaction(pool, async (client) => {
        await client.query('DELETE FROM user_sessions WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
        await client.query('DELETE FROM auth_tokens WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
      }).catch(() => {});
    }
    await closeDbPool(pool);
  });

  async function registerVerifyLogin(app, tokens, prefix) {
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@expense.test`;
    const password = 'ExpenseSecure#2026!';
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: `${prefix} User` }
    });
    const userId = regRes.json().data.user.id;
    createdUserIds.push(userId);

    const verifyEv = tokens
      .filter((t) => t.user.id === userId && t.type === 'EMAIL_VERIFICATION')
      .pop();
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: verifyEv.token }
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    return { userId, email, accessToken: loginRes.json().data.accessToken };
  }

  test('executes categories, mileage, receipts, advances, 3-way SoD, controlled post-approval recall, GL posting, bank disbursements, reversals, DB immutability triggers, and RLS isolation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'exp_owner');
      const submitter = await registerVerifyLogin(app, tokens, 'exp_submitter');
      const approver = await registerVerifyLogin(app, tokens, 'exp_approver');
      const treasurer = await registerVerifyLogin(app, tokens, 'exp_treasurer');
      const tenantB = await registerVerifyLogin(app, tokens, 'exp_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Expense Org', code: `U7E_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;
      expect(orgRes.json().data.organization.defaultCurrency).toBe('PKR');

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other Expense Org', code: `OEX_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hSub = { authorization: `Bearer ${submitter.accessToken}`, 'x-organization-id': orgId };
      const hApp = { authorization: `Bearer ${approver.accessToken}`, 'x-organization-id': orgId };
      const hTreas = {
        authorization: `Bearer ${treasurer.accessToken}`,
        'x-organization-id': orgId
      };
      const hTenantB = {
        authorization: `Bearer ${tenantB.accessToken}`,
        'x-organization-id': orgBId
      };

      for (const uid of [submitter.userId, approver.userId, treasurer.userId]) {
        await app.inject({
          method: 'POST',
          url: '/api/v1/organizations/current/members',
          headers: hOwner,
          payload: { userId: uid, status: 'ACTIVE', isOwner: false }
        });
      }

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const finRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'FINANCE_MANAGER');

      for (const uid of [submitter.userId, approver.userId, treasurer.userId]) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: finRole.id, scopeType: 'ORGANIZATION' }
        });
      }

      // Open fiscal period 2026-12
      const periodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/periods',
        headers: hOwner,
        payload: {
          periodCode: '2026-12',
          name: 'December 2026',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          status: 'OPEN'
        }
      });
      expect(periodRes.statusCode).toBe(201);

      async function createGlAcct(accountCode, name, accountType, isControlAccount = false) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts',
          headers: hOwner,
          payload: {
            accountCode,
            name,
            accountType,
            currencyCode: 'PKR',
            isControlAccount,
            allowDirectPosting: true
          }
        });
        expect(res.statusCode).toBe(201);
        return res.json().data.id;
      }

      const glBankId = await createGlAcct('1010', 'Main Checking GL', 'ASSET');
      const glAdvancesId = await createGlAcct('1310', 'Employee Advances GL', 'ASSET');
      const glTaxRecId = await createGlAcct('1420', 'Input Tax Receivable', 'ASSET');
      const glExpClearingId = await createGlAcct(
        '2150',
        'Reimbursable Expense Payable',
        'LIABILITY',
        true
      );
      const glCashClearId = await createGlAcct('1090', 'Cash Clearing', 'ASSET');
      const glEquityId = await createGlAcct('3000', 'Owner Capital', 'EQUITY');
      const glTravelExpId = await createGlAcct('6110', 'Travel & Mileage Expense', 'EXPENSE');
      const glMealsExpId = await createGlAcct('6120', 'Client Meals & Entertainment', 'EXPENSE');

      // Seed Bank Account + 50,000 PKR deposit
      const bankRes = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/accounts',
        headers: hOwner,
        payload: {
          glAccountId: glBankId,
          accountCode: 'PKR-OPS-01',
          accountName: 'PKR Operating Bank',
          accountType: 'CHECKING',
          currencyCode: 'PKR'
        }
      });
      expect(bankRes.statusCode).toBe(201);
      const bankAccountId = bankRes.json().data.id;

      const depTx = await app.inject({
        method: 'POST',
        url: '/api/v1/banking/transactions',
        headers: hSub,
        payload: {
          bankAccountId,
          txType: 'DEPOSIT',
          txDate: '2026-12-05',
          currencyCode: 'PKR',
          amount: '50000.0000',
          offsetGlAccountId: glEquityId,
          description: 'Initial PKR treasury funding',
          submitForApproval: true
        }
      });
      expect(depTx.statusCode).toBe(201);

      const depPost = await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transactions/${depTx.json().data.id}/approve-post`,
        headers: hApp,
        payload: {}
      });
      expect(depPost.statusCode).toBe(200);

      // Configure Expense Control Settings (autoPostGl = false first to verify post-approval recall & manual GL post)
      const setRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/expenses/settings',
        headers: hOwner,
        payload: {
          expenseClearingAccountId: glExpClearingId,
          defaultExpenseAccountId: glTravelExpId,
          taxReceivableAccountId: glTaxRecId,
          advancesAccountId: glAdvancesId,
          cashClearingAccountId: glCashClearId,
          defaultCurrency: 'PKR',
          requireReceiptAbove: '1000.0000',
          autoPostGl: false,
          blockOverLimit: true
        }
      });
      expect(setRes.statusCode).toBe(200);

      // Create Cost Center + Categories
      const ccRes = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/cost-centers',
        headers: hOwner,
        payload: {
          code: 'CC-LHR',
          name: 'Lahore Commercial Ops',
          costCenterType: 'COST_CENTER',
          budgetLimit: '25000.0000',
          currencyCode: 'PKR'
        }
      });
      expect(ccRes.statusCode).toBe(201);
      const costCenterId = ccRes.json().data.id;

      const catMileageRes = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/categories',
        headers: hOwner,
        payload: {
          code: 'MILEAGE',
          name: 'Field Vehicle Mileage',
          categoryType: 'MILEAGE',
          glAccountId: glTravelExpId,
          requiresReceipt: false,
          mileageRatePerKm: '40.0000',
          maxAmountPerItem: '12000.0000'
        }
      });
      expect(catMileageRes.statusCode).toBe(201);
      const mileageCatId = catMileageRes.json().data.id;

      const catMealsRes = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/categories',
        headers: hOwner,
        payload: {
          code: 'MEALS',
          name: 'Client Meals',
          categoryType: 'MEALS',
          glAccountId: glMealsExpId,
          requiresReceipt: true,
          defaultTaxRatePct: 10,
          maxAmountPerItem: '8000.0000'
        }
      });
      expect(catMealsRes.statusCode).toBe(201);
      const mealsCatId = catMealsRes.json().data.id;

      // Issue Employee Advance (Rs 2,000.00 from bank -> bank balance = 48,000.0000)
      const advRes = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/advances',
        headers: hTreas,
        payload: {
          requesterUserId: submitter.userId,
          costCenterId,
          advanceDate: '2026-12-06',
          amount: '2000.0000',
          purpose: 'Lahore client visit advance',
          bankAccountId
        }
      });
      expect(advRes.statusCode).toBe(201);
      const advanceId = advRes.json().data.id;
      expect(advRes.json().data.currency_code).toBe('PKR');

      // Enforce receipt required above threshold (1000) -> rejected 422
      const missingReceiptRes = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/claims',
        headers: hSub,
        payload: {
          title: 'Missing Receipt Claim',
          claimDate: '2026-12-10',
          lines: [
            {
              expenseDate: '2026-12-10',
              categoryId: mealsCatId,
              description: 'Client dinner',
              quantity: '1',
              unitPrice: '3000.0000'
            }
          ]
        }
      });
      expect(missingReceiptRes.statusCode).toBe(422);

      // Submit valid Claim applying Rs 2,000 advance:
      // Line 1: 100 km * Rs 40 = Rs 4,000.00
      // Line 2: Rs 2,000 + 10% tax (200) = Rs 2,200.00 (Receipt RCP-901)
      // Total = 6,200.00, Advance Applied = 2,000.00 -> Reimbursable = 4,200.00
      const claimRes = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/claims',
        headers: { ...hSub, 'idempotency-key': 'claim-create-1' },
        payload: {
          title: 'Lahore Field Visit',
          claimType: 'EMPLOYEE_REIMBURSEMENT',
          costCenterId,
          advanceId,
          claimDate: '2026-12-10',
          submitImmediately: true,
          lines: [
            {
              expenseDate: '2026-12-10',
              categoryId: mileageCatId,
              description: 'Route A-B 100km',
              isMileage: true,
              quantity: '100.0000'
            },
            {
              expenseDate: '2026-12-10',
              categoryId: mealsCatId,
              description: 'Client lunch',
              quantity: '1',
              unitPrice: '2000.0000',
              receiptReference: 'RCP-901'
            }
          ]
        }
      });
      expect(claimRes.statusCode).toBe(201);
      const claim = claimRes.json().data;
      expect(claim.currency_code).toBe('PKR');
      expect(claim.total_amount).toBe('6200.0000');
      expect(claim.advance_applied_amount).toBe('2000.0000');
      expect(claim.reimbursable_amount).toBe('4200.0000');

      // Idempotent retry returns exact claim
      const claimReplay = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/claims',
        headers: { ...hSub, 'idempotency-key': 'claim-create-1' },
        payload: {
          title: 'Lahore Field Visit',
          claimType: 'EMPLOYEE_REIMBURSEMENT',
          costCenterId,
          advanceId,
          claimDate: '2026-12-10',
          submitImmediately: true,
          lines: [
            {
              expenseDate: '2026-12-10',
              categoryId: mileageCatId,
              description: 'Route A-B 100km',
              isMileage: true,
              quantity: '100.0000'
            },
            {
              expenseDate: '2026-12-10',
              categoryId: mealsCatId,
              description: 'Client lunch',
              quantity: '1',
              unitPrice: '2000.0000',
              receiptReference: 'RCP-901'
            }
          ]
        }
      });
      expect(claimReplay.json().data.id).toBe(claim.id);

      // SoD: Submitter cannot self-approve -> 403
      const selfAppRes = await app.inject({
        method: 'POST',
        url: `/api/v1/expenses/claims/${claim.id}/decide`,
        headers: hSub,
        payload: { decision: 'APPROVE' }
      });
      expect(selfAppRes.statusCode).toBe(403);

      // Approver approves claim -> APPROVED
      const appRes = await app.inject({
        method: 'POST',
        url: `/api/v1/expenses/claims/${claim.id}/decide`,
        headers: hApp,
        payload: { decision: 'APPROVE' }
      });
      expect(appRes.statusCode).toBe(200);
      expect(appRes.json().data.status).toBe('APPROVED');

      // Direct edit after approval rejected (422) & DB immutability trigger enforced
      const directPatchRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/expenses/claims/${claim.id}`,
        headers: hSub,
        payload: { title: 'Tampered after approval' }
      });
      expect(directPatchRes.statusCode).toBe(422);

      await expect(
        withTenantTransaction(pool, { organizationId: orgId, userId: owner.userId }, (client) =>
          client.query(`UPDATE expense_claims SET total_amount = 9999 WHERE id = $1`, [claim.id])
        )
      ).rejects.toThrow(/cannot be edited in place|immutable/);

      // Controlled Recall for Resubmission -> revision 2 -> Update -> Resubmit -> Approve -> Post GL
      const recallRes = await app.inject({
        method: 'POST',
        url: `/api/v1/expenses/claims/${claim.id}/recall`,
        headers: hSub,
        payload: { reason: 'Correcting mileage notes for audit' }
      });
      expect(recallRes.statusCode).toBe(200);
      expect(recallRes.json().data.status).toBe('RETURNED');
      expect(recallRes.json().data.revision_no).toBe(2);

      const editRecalledRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/expenses/claims/${claim.id}`,
        headers: hSub,
        payload: { title: 'Lahore Field Visit (Rev 2)' }
      });
      expect(editRecalledRes.statusCode).toBe(200);

      const resubmitRes = await app.inject({
        method: 'POST',
        url: `/api/v1/expenses/claims/${claim.id}/submit`,
        headers: hSub,
        payload: {}
      });
      expect(resubmitRes.statusCode).toBe(200);

      const reapproveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/expenses/claims/${claim.id}/decide`,
        headers: hApp,
        payload: { decision: 'APPROVE' }
      });
      expect(reapproveRes.statusCode).toBe(200);

      const postRes = await app.inject({
        method: 'POST',
        url: `/api/v1/expenses/claims/${claim.id}/post`,
        headers: hOwner,
        payload: { postingDate: '2026-12-10' }
      });
      expect(postRes.statusCode).toBe(200);
      expect(postRes.json().data.status).toBe('POSTED');
      expect(postRes.json().data.gl_journal_entry_id).toBeTruthy();

      // 3-Way SoD: Submitter AND Approver cannot release reimbursement -> 403
      const subReimb = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/reimbursements',
        headers: hSub,
        payload: { claimId: claim.id, paymentDate: '2026-12-12', bankAccountId }
      });
      expect(subReimb.statusCode).toBe(403);

      const appReimb = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/reimbursements',
        headers: hApp,
        payload: { claimId: claim.id, paymentDate: '2026-12-12', bankAccountId }
      });
      expect(appReimb.statusCode).toBe(403);

      // Independent Treasurer releases full Rs 4,200 reimbursement with Idempotency-Key
      const reimbRes = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/reimbursements',
        headers: { ...hTreas, 'idempotency-key': 'reimb-1' },
        payload: {
          claimId: claim.id,
          paymentDate: '2026-12-12',
          paymentMethod: 'BANK_TRANSFER',
          bankAccountId
        }
      });
      expect(reimbRes.statusCode).toBe(201);
      expect(reimbRes.json().data.claim.status).toBe('REIMBURSED');
      const reimbursementId = reimbRes.json().data.reimbursement.id;

      const reimbReplay = await app.inject({
        method: 'POST',
        url: '/api/v1/expenses/reimbursements',
        headers: { ...hTreas, 'idempotency-key': 'reimb-1' },
        payload: {
          claimId: claim.id,
          paymentDate: '2026-12-12',
          paymentMethod: 'BANK_TRANSFER',
          bankAccountId
        }
      });
      expect(reimbReplay.json().data.reimbursement.id).toBe(reimbursementId);

      // Zero-variance Expense-to-GL & Cash-to-GL reconciliation
      const expReconRes = await app.inject({
        method: 'GET',
        url: '/api/v1/expenses/reconcile',
        headers: hOwner
      });
      expect(expReconRes.statusCode).toBe(200);
      expect(expReconRes.json().data.reconciled).toBe(true);
      expect(expReconRes.json().data.variance).toBe('0.0000');

      const bankPosRes = await app.inject({
        method: 'GET',
        url: '/api/v1/banking/cash-position',
        headers: hOwner
      });
      expect(bankPosRes.statusCode).toBe(200);
      expect(bankPosRes.json().data.allReconciled).toBe(true);
      expect(bankPosRes.json().data.totalVariance).toBe('0.0000');
      expect(bankPosRes.json().data.totalBookBalance).toBe('43800.0000'); // 50k - 2k adv - 4.2k reimb

      // Reversal flow: Reverse Reimbursement -> Claim returns to POSTED -> Reverse Claim
      const revReimbRes = await app.inject({
        method: 'POST',
        url: `/api/v1/expenses/reimbursements/${reimbursementId}/reverse`,
        headers: hOwner,
        payload: { reversalReason: 'Wrong payout bank batch' }
      });
      expect(revReimbRes.statusCode).toBe(200);
      expect(revReimbRes.json().data.claim.status).toBe('POSTED');

      const revClaimRes = await app.inject({
        method: 'POST',
        url: `/api/v1/expenses/claims/${claim.id}/reverse`,
        headers: hOwner,
        payload: { reversalReason: 'Duplicate field claim' }
      });
      expect(revClaimRes.statusCode).toBe(200);
      expect(revClaimRes.json().data.status).toBe('REVERSED');

      // RLS Tenant Isolation
      const crossTenantList = await app.inject({
        method: 'GET',
        url: '/api/v1/expenses/claims',
        headers: hTenantB
      });
      expect(crossTenantList.statusCode).toBe(200);
      expect(crossTenantList.json().data).toEqual([]);

      const crossTenantDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/expenses/claims/${claim.id}`,
        headers: hTenantB
      });
      expect(crossTenantDetail.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
