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

describe('Phase 34 Live PostgreSQL Budgeting, Cost Controls & Variance Analysis', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@budget.test`;
    const password = 'BudgetSecure#2026!';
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

  test('executes budget versions, SoD approvals, DB immutability triggers, controlled revisions, WARN/BLOCK policies, GL actual variance, forecasts, CSV export, permission isolation, and RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'bdg_owner');
      const maker = await registerVerifyLogin(app, tokens, 'bdg_maker');
      const checker = await registerVerifyLogin(app, tokens, 'bdg_checker');
      const viewer = await registerVerifyLogin(app, tokens, 'bdg_viewer');
      const tenantB = await registerVerifyLogin(app, tokens, 'bdg_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Budget Org', code: `U7G_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other Budget Org', code: `OBG_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hMaker = { authorization: `Bearer ${maker.accessToken}`, 'x-organization-id': orgId };
      const hChecker = {
        authorization: `Bearer ${checker.accessToken}`,
        'x-organization-id': orgId
      };
      const hViewer = { authorization: `Bearer ${viewer.accessToken}`, 'x-organization-id': orgId };
      const hTenantB = {
        authorization: `Bearer ${tenantB.accessToken}`,
        'x-organization-id': orgBId
      };

      for (const uid of [maker.userId, checker.userId, viewer.userId]) {
        await app.inject({
          method: 'POST',
          url: '/api/v1/organizations/current/members',
          headers: hOwner,
          payload: { userId: uid, status: 'ACTIVE', isOwner: false }
        });
      }

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const finRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'FINANCE_MANAGER');
      const viewerRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'VIEWER');

      for (const uid of [maker.userId, checker.userId]) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: finRole.id, scopeType: 'ORGANIZATION' }
        });
      }
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${viewer.userId}/roles`,
        headers: hOwner,
        payload: { roleId: viewerRole.id, scopeType: 'ORGANIZATION' }
      });

      // Open fiscal period 2026-12 + COA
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

      async function createGlAcct(accountCode, name, accountType) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts',
          headers: hOwner,
          payload: { accountCode, name, accountType, currencyCode: 'PKR', allowDirectPosting: true }
        });
        expect(res.statusCode).toBe(201);
        return res.json().data.id;
      }

      const glCashId = await createGlAcct('1010', 'Operating Cash', 'ASSET');
      const glMktgExpId = await createGlAcct('6210', 'Marketing Campaigns', 'EXPENSE');

      // Explicit BLOCK Policy (warn 80%, block 100%)
      const polRes = await app.inject({
        method: 'POST',
        url: '/api/v1/budgeting/policies',
        headers: hOwner,
        payload: {
          policyCode: 'POL-MKTG-BLOCK',
          name: 'Strict Marketing Budget Block',
          dimensionType: 'ACCOUNT',
          enforcementMode: 'BLOCK',
          warningThresholdPct: 80,
          blockThresholdPct: 100
        }
      });
      expect(polRes.statusCode).toBe(201);
      const policyId = polRes.json().data.id;

      // Maker creates Annual Budget v1 = Rs 50,000.0000
      const bdgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/budgeting/budgets',
        headers: hMaker,
        payload: {
          name: 'FY 2026 Marketing Budget',
          budgetType: 'DEPARTMENTAL',
          scopeType: 'DEPARTMENT',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          currencyCode: 'PKR',
          controlPolicyId: policyId,
          submitImmediately: true,
          lines: [
            {
              glAccountId: glMktgExpId,
              periodStartDate: '2026-12-01',
              periodEndDate: '2026-12-31',
              allocatedAmount: '50000.0000',
              notes: 'December Digital Ads'
            }
          ]
        }
      });
      expect(bdgRes.statusCode).toBe(201);
      const budgetId = bdgRes.json().data.budget.id;
      const v1Id = bdgRes.json().data.version.id;
      expect(bdgRes.json().data.budget.currency_code).toBe('PKR');

      // SoD: Maker cannot self-approve v1 -> 403
      const selfApp = await app.inject({
        method: 'POST',
        url: `/api/v1/budgeting/versions/${v1Id}/decide`,
        headers: hMaker,
        payload: { decision: 'APPROVE' }
      });
      expect(selfApp.statusCode).toBe(403);

      // Checker approves + activates v1
      const appV1 = await app.inject({
        method: 'POST',
        url: `/api/v1/budgeting/versions/${v1Id}/decide`,
        headers: hChecker,
        payload: { decision: 'APPROVE' }
      });
      expect(appV1.statusCode).toBe(200);
      expect(appV1.json().data.status).toBe('APPROVED');

      const actV1 = await app.inject({
        method: 'POST',
        url: `/api/v1/budgeting/versions/${v1Id}/activate`,
        headers: hOwner,
        payload: {}
      });
      expect(actV1.statusCode).toBe(200);
      expect(actV1.json().data.version.status).toBe('ACTIVE');

      // DB Immutability trigger blocks modifying approved/active v1 numbers directly
      await expect(
        withTenantTransaction(pool, { organizationId: orgId, userId: owner.userId }, (client) =>
          client.query(`UPDATE budget_versions SET total_allocated = 999999 WHERE id = $1`, [v1Id])
        )
      ).rejects.toThrow(/immutable/);

      // Authoritative GL Posting of Rs 30,000.0000 actual spend to 6210
      const jCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/journals',
        headers: hMaker,
        payload: {
          postingDate: '2026-12-10',
          currencyCode: 'PKR',
          functionalCurrency: 'PKR',
          memo: 'December ad campaign spend',
          lines: [
            { accountId: glMktgExpId, debitAmount: '30000.0000', creditAmount: '0' },
            { accountId: glCashId, debitAmount: '0', creditAmount: '30000.0000' }
          ]
        }
      });
      expect(jCreate.statusCode).toBe(201);
      const jId = jCreate.json().data.id;

      await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/journals/${jId}/submit`,
        headers: hMaker,
        payload: {}
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/journals/${jId}/approve`,
        headers: hChecker,
        payload: {}
      });
      const jPost = await app.inject({
        method: 'POST',
        url: `/api/v1/accounting/journals/${jId}/post`,
        headers: hOwner,
        payload: {}
      });
      expect(jPost.statusCode).toBe(200);

      // Record Commitment of Rs 15,000.0000 (30k actual + 15k committed = 45k / 50k = 90% >= 80% WARN)
      const checkWarnRes = await app.inject({
        method: 'POST',
        url: '/api/v1/budgeting/check',
        headers: { ...hMaker, 'idempotency-key': 'chk-warn-1' },
        payload: {
          budgetId,
          glAccountId: glMktgExpId,
          transactionDate: '2026-12-12',
          amount: '15000.0000',
          eventType: 'COMMITMENT',
          commit: true,
          sourceDocumentNumber: 'PO-2026-101'
        }
      });
      expect(checkWarnRes.statusCode).toBe(200);
      expect(checkWarnRes.json().data.evaluation.policyOutcome).toBe('WARNED');
      expect(checkWarnRes.json().data.evaluation.utilizationPct).toBe(90);

      // Next commitment of Rs 10,000.0000 reaches 55k / 50k = 110% -> Blocked with 422 BUDGET_EXCEEDED
      const checkBlockRes = await app.inject({
        method: 'POST',
        url: '/api/v1/budgeting/check',
        headers: hMaker,
        payload: {
          budgetId,
          glAccountId: glMktgExpId,
          transactionDate: '2026-12-14',
          amount: '10000.0000',
          eventType: 'COMMITMENT',
          commit: true,
          sourceDocumentNumber: 'PO-2026-102'
        }
      });
      expect(checkBlockRes.statusCode).toBe(422);
      expect(checkBlockRes.json().error.code).toBe('BUDGET_EXCEEDED');

      // Controlled Revision v2 expands allocation to Rs 75,000.0000 -> Submit -> Approve -> Activate supersedes v1
      const revRes = await app.inject({
        method: 'POST',
        url: `/api/v1/budgeting/budgets/${budgetId}/revisions`,
        headers: hMaker,
        payload: {
          revisionReason: 'Q4 board-approved marketing expansion',
          lines: [
            {
              glAccountId: glMktgExpId,
              periodStartDate: '2026-12-01',
              periodEndDate: '2026-12-31',
              allocatedAmount: '75000.0000'
            }
          ]
        }
      });
      expect(revRes.statusCode).toBe(201);
      const v2Id = revRes.json().data.version.id;

      await app.inject({
        method: 'POST',
        url: `/api/v1/budgeting/versions/${v2Id}/submit`,
        headers: hMaker,
        payload: {}
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/budgeting/versions/${v2Id}/decide`,
        headers: hChecker,
        payload: { decision: 'APPROVE' }
      });
      const actV2 = await app.inject({
        method: 'POST',
        url: `/api/v1/budgeting/versions/${v2Id}/activate`,
        headers: hOwner,
        payload: {}
      });
      expect(actV2.statusCode).toBe(200);

      // Re-run commitment of 10k -> now 30k actual + 10k committed = 40k / 75k = 53.33% ALLOWED!
      const checkAllowRes = await app.inject({
        method: 'POST',
        url: '/api/v1/budgeting/check',
        headers: hMaker,
        payload: {
          budgetId,
          glAccountId: glMktgExpId,
          transactionDate: '2026-12-15',
          amount: '10000.0000',
          eventType: 'COMMITMENT',
          commit: true,
          sourceDocumentNumber: 'PO-2026-102'
        }
      });
      expect(checkAllowRes.statusCode).toBe(200);
      expect(checkAllowRes.json().data.evaluation.policyOutcome).toBe('ALLOWED');

      // Variance & Scenario Forecast & CSV Export
      const varRes = await app.inject({
        method: 'GET',
        url: `/api/v1/budgeting/variance?budgetId=${budgetId}`,
        headers: hOwner
      });
      expect(varRes.statusCode).toBe(200);
      expect(varRes.json().data.summary.actualAmount).toBe('30000.0000');
      expect(varRes.json().data.summary.budgetedAmount).toBe('75000.0000');

      const fcRes = await app.inject({
        method: 'POST',
        url: '/api/v1/budgeting/forecasts',
        headers: hMaker,
        payload: {
          budgetId,
          name: 'Growth +10% Scenario',
          scenarioType: 'OPTIMISTIC',
          growthAdjustmentPct: 10,
          costAdjustmentPct: 0
        }
      });
      expect(fcRes.statusCode).toBe(201);
      expect(fcRes.json().data.projected_total).toBe('82500.0000');

      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/budgeting/variance/export?budgetId=${budgetId}`,
        headers: hOwner
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.payload).toContain('budget_code');
      expect(csvRes.payload).toContain('30000.0000');

      // Cross-Module Permission Isolation (26-USER-ROLES-PERMISSIONS Sec 226):
      // Viewer can view budgets (200) cleanly without getting GL journal creation privileges (403)
      const viewerBdgRes = await app.inject({
        method: 'GET',
        url: '/api/v1/budgeting/budgets',
        headers: hViewer
      });
      expect(viewerBdgRes.statusCode).toBe(200);

      const viewerGlRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/journals',
        headers: hViewer,
        payload: {
          postingDate: '2026-12-15',
          lines: [
            { accountId: glMktgExpId, debitAmount: '10', creditAmount: '0' },
            { accountId: glCashId, debitAmount: '0', creditAmount: '10' }
          ]
        }
      });
      expect(viewerGlRes.statusCode).toBe(403);

      // RLS Tenant Isolation
      const crossTenantList = await app.inject({
        method: 'GET',
        url: '/api/v1/budgeting/budgets',
        headers: hTenantB
      });
      expect(crossTenantList.statusCode).toBe(200);
      expect(crossTenantList.json().data).toEqual([]);

      const crossTenantDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/budgeting/budgets/${budgetId}`,
        headers: hTenantB
      });
      expect(crossTenantDetail.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
