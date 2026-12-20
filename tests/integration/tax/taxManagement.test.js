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

describe('Phase 35 Live PostgreSQL Tax Configuration & Processing', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@tax.test`;
    const password = 'TaxSecure#2026!';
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

  test('executes jurisdictions, versioned rates, historical snapshot immutability, SoD exemptions & GL posting, reversals, liability reports, CSV export, and RLS isolation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'tax_owner');
      const maker = await registerVerifyLogin(app, tokens, 'tax_maker');
      const checker = await registerVerifyLogin(app, tokens, 'tax_checker');
      const viewer = await registerVerifyLogin(app, tokens, 'tax_viewer');
      const tenantB = await registerVerifyLogin(app, tokens, 'tax_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Tax Org', code: `U7T_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other Tax Org', code: `OTT_${crypto.randomUUID().slice(0, 6)}` }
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

      // Open fiscal periods 2026-06 & 2026-12 + Tax GL Accounts
      for (const p of [
        {
          periodCode: '2026-06',
          name: 'June 2026',
          startDate: '2026-06-01',
          endDate: '2026-06-30'
        },
        { periodCode: '2026-12', name: 'Dec 2026', startDate: '2026-12-01', endDate: '2026-12-31' }
      ]) {
        const pr = await app.inject({
          method: 'POST',
          url: '/api/v1/accounting/periods',
          headers: hOwner,
          payload: { ...p, status: 'OPEN' }
        });
        expect(pr.statusCode).toBe(201);
      }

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

      const glClearingId = await createGlAcct('1090', 'Tax Clearing Offset', 'ASSET');
      const glOutTaxId = await createGlAcct('2210', 'Output Sales Tax Payable', 'LIABILITY');
      const glInTaxId = await createGlAcct('1310', 'Input Sales Tax Recoverable', 'ASSET');

      // 1. Jurisdiction & Tax Code GST-18 (initial v1 = 18% from 2026-01-01)
      const jurRes = await app.inject({
        method: 'POST',
        url: '/api/v1/tax/jurisdictions',
        headers: hOwner,
        payload: {
          jurisdictionCode: 'PK-FED',
          name: 'Federal Revenue Authority',
          countryCode: 'PK',
          filingFrequency: 'MONTHLY',
          currencyCode: 'PKR'
        }
      });
      expect(jurRes.statusCode).toBe(201);
      const jurisdictionId = jurRes.json().data.id;

      const codeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/tax/codes',
        headers: hOwner,
        payload: {
          jurisdictionId,
          taxCode: 'GST-STD',
          name: 'Standard GST',
          taxCategory: 'GST_VAT',
          scopeType: 'BOTH',
          outputTaxAccountId: glOutTaxId,
          inputTaxAccountId: glInTaxId,
          roundingMode: 'HALF_UP',
          roundingPrecision: 2,
          initialRate: {
            ratePercent: '18',
            effectiveFrom: '2026-01-01',
            isInclusive: false
          }
        }
      });
      expect(codeRes.statusCode).toBe(201);
      const taxCodeId = codeRes.json().data.id;

      // 2. Maker computes & persists TX-1 on 2026-06-15 at 18% (Rs 1000 -> Rs 180 tax) with Idempotency-Key
      const idempKey1 = `tax-calc-${crypto.randomUUID()}`;
      const tx1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/tax/calculate',
        headers: { ...hMaker, 'idempotency-key': idempKey1 },
        payload: {
          transactionDate: '2026-06-15',
          direction: 'OUTPUT_SALE',
          jurisdictionId,
          taxCodeId,
          baseAmount: '1000.00',
          currencyCode: 'PKR',
          functionalCurrency: 'PKR',
          sourceDocumentNumber: 'INV-2026-0615',
          persistTransaction: true
        }
      });
      expect(tx1Res.statusCode).toBe(201);
      const tx1 = tx1Res.json().data.transaction;
      expect(tx1.taxAmount).toBe('180.0000');
      expect(tx1.grossAmount).toBe('1180.0000');

      const tx1Replay = await app.inject({
        method: 'POST',
        url: '/api/v1/tax/calculate',
        headers: { ...hMaker, 'idempotency-key': idempKey1 },
        payload: {
          transactionDate: '2026-06-15',
          direction: 'OUTPUT_SALE',
          jurisdictionId,
          taxCodeId,
          baseAmount: '1000.00',
          currencyCode: 'PKR',
          functionalCurrency: 'PKR',
          sourceDocumentNumber: 'INV-2026-0615',
          persistTransaction: true
        }
      });
      expect(tx1Replay.json().data.transaction.id).toBe(tx1.id);

      // 3. Rate change: add v2 = 15% effective 2026-12-01
      const rateV2Res = await app.inject({
        method: 'POST',
        url: `/api/v1/tax/codes/${taxCodeId}/rates`,
        headers: hOwner,
        payload: {
          ratePercent: '15',
          effectiveFrom: '2026-12-01',
          isInclusive: false,
          notes: 'FY statutory rate reduction'
        }
      });
      expect(rateV2Res.statusCode).toBe(201);
      expect(rateV2Res.json().data.rateVersions).toHaveLength(2);

      // Maker cannot self-post tx1 (SOD_TAX_POST_MAKER_CHECKER); Checker posts tx1
      const selfPost = await app.inject({
        method: 'POST',
        url: `/api/v1/tax/transactions/${tx1.id}/post`,
        headers: hMaker,
        payload: { offsetAccountId: glClearingId, expectedVersion: tx1.version }
      });
      expect(selfPost.statusCode).toBe(403);

      const checkerPost = await app.inject({
        method: 'POST',
        url: `/api/v1/tax/transactions/${tx1.id}/post`,
        headers: hChecker,
        payload: { offsetAccountId: glClearingId, expectedVersion: tx1.version }
      });
      expect(checkerPost.statusCode).toBe(200);
      const postedTx1 = checkerPost.json().data;
      expect(postedTx1.status).toBe('POSTED');
      expect(postedTx1.glJournalEntryId).toBeTruthy();
      // Historical snapshot stays 180.0000 (18%) even after v2 (15%) was added
      expect(postedTx1.taxAmount).toBe('180.0000');

      // 4. DB immutability trigger blocks direct SQL tampering/deletion on POSTED transaction
      await expect(
        withTenantTransaction(pool, { organizationId: orgId, userId: owner.userId }, (client) =>
          client.query(`UPDATE tax_transactions SET tax_amount = 999.0000 WHERE id = $1`, [tx1.id])
        )
      ).rejects.toThrow(/immutable/);

      // 5. Exemption SoD workflow & 100% exempt calculation
      const exCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/tax/exemptions',
        headers: hMaker,
        payload: {
          certificateNumber: 'EX-PK-2026',
          partyType: 'TRANSACTION',
          taxCodeId,
          exemptionRatePct: '100',
          effectiveFrom: '2026-01-01',
          reason: 'Export tax zero exemption',
          submitImmediately: true
        }
      });
      expect(exCreate.statusCode).toBe(201);
      const ex1 = exCreate.json().data;

      const exSelfApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/tax/exemptions/${ex1.id}/decide`,
        headers: hMaker,
        payload: { decision: 'APPROVE', expectedVersion: ex1.version }
      });
      expect(exSelfApprove.statusCode).toBe(403);

      const exApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/tax/exemptions/${ex1.id}/decide`,
        headers: hChecker,
        payload: { decision: 'APPROVE', expectedVersion: ex1.version }
      });
      expect(exApprove.statusCode).toBe(200);
      expect(exApprove.json().data.status).toBe('APPROVED');

      const exemptCalc = await app.inject({
        method: 'POST',
        url: '/api/v1/tax/calculate',
        headers: hMaker,
        payload: {
          transactionDate: '2026-12-10',
          direction: 'OUTPUT_SALE',
          taxCodeId,
          baseAmount: '1000.00',
          exemptionId: ex1.id,
          persistTransaction: false
        }
      });
      expect(exemptCalc.statusCode).toBe(200);
      expect(exemptCalc.json().data.exemptAmount).toBe('1000.0000');
      expect(exemptCalc.json().data.taxAmount).toBe('0.0000');

      // 6. Reverse tx1 cleanly, post Dec output & input transactions using 15% v2 rate, inspect summary + CSV export
      const revRes = await app.inject({
        method: 'POST',
        url: `/api/v1/tax/transactions/${tx1.id}/reverse`,
        headers: hChecker,
        payload: { reversalDate: '2026-06-20', reason: 'Credit note cancellation' }
      });
      expect(revRes.statusCode).toBe(200);
      expect(revRes.json().data.status).toBe('REVERSED');
      expect(revRes.json().data.reversalJournalEntryId).toBeTruthy();

      const decOutRes = await app.inject({
        method: 'POST',
        url: '/api/v1/tax/calculate',
        headers: hMaker,
        payload: {
          transactionDate: '2026-12-10',
          direction: 'OUTPUT_SALE',
          jurisdictionId,
          taxCodeId,
          baseAmount: '2000.00',
          persistTransaction: true
        }
      });
      const decOut = decOutRes.json().data.transaction;
      expect(decOut.taxAmount).toBe('300.0000'); // 15% active on 2026-12-10
      await app.inject({
        method: 'POST',
        url: `/api/v1/tax/transactions/${decOut.id}/post`,
        headers: hChecker,
        payload: { offsetAccountId: glClearingId }
      });

      const decInRes = await app.inject({
        method: 'POST',
        url: '/api/v1/tax/calculate',
        headers: hMaker,
        payload: {
          transactionDate: '2026-12-12',
          direction: 'INPUT_PURCHASE',
          jurisdictionId,
          taxCodeId,
          baseAmount: '1000.00',
          persistTransaction: true
        }
      });
      const decIn = decInRes.json().data.transaction;
      expect(decIn.taxAmount).toBe('150.0000');
      await app.inject({
        method: 'POST',
        url: `/api/v1/tax/transactions/${decIn.id}/post`,
        headers: hChecker,
        payload: { offsetAccountId: glClearingId }
      });

      const summaryRes = await app.inject({
        method: 'GET',
        url: '/api/v1/tax/reports/summary',
        headers: hViewer
      });
      expect(summaryRes.statusCode).toBe(200);
      expect(summaryRes.json().data.summary.outputTax).toBe('300.0000');
      expect(summaryRes.json().data.summary.recoverableInputTax).toBe('150.0000');
      expect(summaryRes.json().data.summary.netPayableTax).toBe('150.0000');

      const csvDenied = await app.inject({
        method: 'GET',
        url: '/api/v1/tax/reports/export',
        headers: hViewer
      });
      expect(csvDenied.statusCode).toBe(403);

      const csvOk = await app.inject({
        method: 'GET',
        url: '/api/v1/tax/reports/export',
        headers: hChecker
      });
      expect(csvOk.statusCode).toBe(200);
      expect(csvOk.headers['content-type']).toContain('text/csv');
      expect(csvOk.payload).toContain('TaxTxNumber,TransactionDate,Direction');

      // 7. Tenant B RLS isolation
      const tenantBList = await app.inject({
        method: 'GET',
        url: '/api/v1/tax/codes',
        headers: hTenantB
      });
      expect(tenantBList.statusCode).toBe(200);
      expect(tenantBList.json().data).toHaveLength(0);

      const tenantBTxFetch = await app.inject({
        method: 'GET',
        url: `/api/v1/tax/transactions/${decOut.id}`,
        headers: hTenantB
      });
      expect(tenantBTxFetch.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
