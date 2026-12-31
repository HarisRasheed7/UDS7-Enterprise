'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { migrateUp } = require('../../../database/migrator');
const { closeDbPool, createDbPool, withTransaction } = require('../../../server/src/database');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 43 Live PostgreSQL Supply Chain Management, Replenishment, Scorecards & Risks', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@scm.test`;
    const password = 'ScmSecure#2026!';
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: `${prefix} User` }
    });
    expect(regRes.statusCode).toBe(201);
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

  async function addMemberWithRole(app, hOwner, orgId, userId, roleCode) {
    await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/members',
      headers: hOwner,
      payload: { userId, status: 'ACTIVE', isOwner: false }
    });
    const rolesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/roles',
      headers: hOwner
    });
    const role = (rolesRes.json().data.roles || []).find((r) => r.code === roleCode);
    await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userId}/roles`,
      headers: hOwner,
      payload: { roleId: role.id, organizationId: orgId }
    });
  }

  test('evaluates inventory & demand cleanly without premature commits, enforces SoD approval, converts to formal PR & Transfer idempotently, scores suppliers, scans risks & enforces RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'scm_owner');
      const planner = await registerVerifyLogin(app, tokens, 'scm_plan');
      const approver = await registerVerifyLogin(app, tokens, 'scm_appr');
      const viewer = await registerVerifyLogin(app, tokens, 'scm_view');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'scm_tenb');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: {
          name: 'Khyber Logistics & Supply Co',
          code: `KHY_${crypto.randomUUID().slice(0, 6)}`,
          defaultCurrency: 'PKR'
        }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;
      const companyId = orgRes.json().data.defaultCompany.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Rival Supply Corp', code: `RSC_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hPlanner = {
        authorization: `Bearer ${planner.accessToken}`,
        'x-organization-id': orgId
      };
      const hApprover = {
        authorization: `Bearer ${approver.accessToken}`,
        'x-organization-id': orgId
      };
      const hViewer = {
        authorization: `Bearer ${viewer.accessToken}`,
        'x-organization-id': orgId
      };
      const hTenantB = {
        authorization: `Bearer ${tenantBUser.accessToken}`,
        'x-organization-id': orgBId
      };

      await addMemberWithRole(app, hOwner, orgId, planner.userId, 'INVENTORY_OPERATOR');
      await addMemberWithRole(app, hOwner, orgId, approver.userId, 'FINANCE_MANAGER');
      await addMemberWithRole(app, hOwner, orgId, viewer.userId, 'VIEWER');

      // 1. Setup Locations, Warehouses (Hub + Branch), UOM, Supplier, Customer, Products & Stock
      const locHubRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: { companyId, code: 'SCM-HUB', name: 'Central Hub', locationType: 'WAREHOUSE' }
      });
      expect(locHubRes.statusCode).toBe(201);
      const hubLocId = locHubRes.json().data.location.id;

      const locBrRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: { companyId, code: 'SCM-BR1', name: 'Lahore Depot', locationType: 'WAREHOUSE' }
      });
      expect(locBrRes.statusCode).toBe(201);
      const branchLocId = locBrRes.json().data.location.id;

      const whHubRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: { locationId: hubLocId, code: 'WH-HUB', name: 'Central Supply Hub' }
      });
      expect(whHubRes.statusCode).toBe(201);
      const whHubId = whHubRes.json().data.id;

      const whBrRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: { locationId: branchLocId, code: 'WH-BR1', name: 'Lahore Fulfillment WH' }
      });
      expect(whBrRes.statusCode).toBe(201);
      const whBrId = whBrRes.json().data.id;

      // Grant approver transfer capability in both warehouses for conversion test
      await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whHubId}/access-grants`,
        headers: hOwner,
        payload: {
          userId: approver.userId,
          canView: true,
          canTransferOut: true,
          canTransferIn: true
        }
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${whBrId}/access-grants`,
        headers: hOwner,
        payload: {
          userId: approver.userId,
          canView: true,
          canTransferOut: true,
          canTransferIn: true
        }
      });

      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'KG', name: 'Kilogram', uomCategory: 'WEIGHT', isBase: true }
      });
      const uomId = uomRes.json().data.uom.id;

      const supRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/suppliers',
        headers: hOwner,
        payload: {
          companyId,
          supplierCode: 'SUP-INDUS',
          name: 'Indus Chemical Suppliers',
          currencyCode: 'PKR',
          leadTimeDays: 7
        }
      });
      expect(supRes.statusCode).toBe(201);
      const supplierId = supRes.json().data.supplier.id;

      const custRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/customers',
        headers: hOwner,
        payload: {
          companyId,
          customerCode: 'CUST-LHR',
          name: 'Lahore Distributors',
          currencyCode: 'PKR',
          creditLimit: '50000.0000'
        }
      });
      expect(custRes.statusCode).toBe(201);
      const customerId = custRes.json().data.customer.id;

      const p1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'RAW-RESIN',
          name: 'Industrial Resin',
          productType: 'RAW_MATERIAL',
          defaultUomId: uomId,
          currencyCode: 'PKR',
          standardCost: '250.0000',
          sellingPrice: '400.0000'
        }
      });
      const p1Id = p1Res.json().data.product.id;

      const p2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'PACK-DRUM',
          name: '25L Steel Drum',
          productType: 'RAW_MATERIAL',
          defaultUomId: uomId,
          currencyCode: 'PKR',
          standardCost: '500.0000',
          sellingPrice: '700.0000'
        }
      });
      const p2Id = p2Res.json().data.product.id;

      // Initial stock: 15 KG Resin at Hub, 50 Drums at Hub
      const rxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: hubLocId,
          effectiveAt: new Date().toISOString(),
          lines: [
            { productId: p1Id, uomId, quantity: '15.0000', unitCost: '250.0000' },
            { productId: p2Id, uomId, quantity: '50.0000', unitCost: '500.0000' }
          ]
        }
      });
      expect(rxRes.statusCode).toBe(201);

      // Open confirmed Sales Order reserving 12 KG Resin at Hub -> net = 15 - 12 = 3.0000!
      const soRes = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/orders',
        headers: hOwner,
        payload: {
          companyId,
          customerId,
          sourceLocationId: hubLocId,
          orderDate: '2026-12-31',
          lines: [{ productId: p1Id, uomId, quantity: '12.0000', unitPrice: '400.0000' }]
        }
      });
      expect(soRes.statusCode).toBe(201);
      const soId = soRes.json().data.id;
      const soConf = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${soId}/confirm`,
        headers: hOwner,
        payload: { expectedVersion: soRes.json().data.version }
      });
      expect(soConf.statusCode).toBe(200);

      // 2. Planner defines 2 Replenishment Policies (PURCHASE at Hub & TRANSFER from Hub->Branch)
      const pol1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/scm/policies',
        headers: hPlanner,
        payload: {
          companyId,
          productId: p1Id,
          uomId,
          locationId: hubLocId,
          warehouseId: whHubId,
          preferredSupplierId: supplierId,
          replenishmentMethod: 'REORDER_POINT',
          reorderPointQty: '15.0000',
          safetyStockQty: '5.0000',
          maxStockQty: '30.0000',
          orderMultipleQty: '5.0000',
          leadTimeDays: 7,
          unitCostPkr: '250.0000'
        }
      });
      expect(pol1Res.statusCode).toBe(201);

      const pol2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/scm/policies',
        headers: hPlanner,
        payload: {
          companyId,
          productId: p2Id,
          uomId,
          locationId: branchLocId,
          warehouseId: whBrId,
          sourceWarehouseId: whHubId,
          replenishmentMethod: 'MIN_MAX',
          minStockQty: '10.0000',
          maxStockQty: '25.0000',
          safetyStockQty: '5.0000',
          orderMultipleQty: '5.0000',
          leadTimeDays: 3,
          unitCostPkr: '500.0000'
        }
      });
      expect(pol2Res.statusCode).toBe(201);

      // 3. Planner runs simulation (must NOT create unapproved POs, PRs, or Transfers!)
      const runRes = await app.inject({
        method: 'POST',
        url: '/api/v1/scm/replenishment-runs',
        headers: hPlanner,
        payload: {
          companyId,
          runName: 'Year-End Supply Run',
          horizonStart: '2026-12-31',
          horizonEnd: '2027-01-14',
          submitImmediately: true
        }
      });
      expect(runRes.statusCode).toBe(201);
      const run = runRes.json().data;
      expect(run.status).toBe('PENDING_APPROVAL');
      expect(run.recommendations.length).toBe(2);

      const purchaseRec = run.recommendations.find((r) => r.action_type === 'PURCHASE');
      const transferRec = run.recommendations.find((r) => r.action_type === 'TRANSFER');
      expect(purchaseRec).toBeTruthy();
      expect(transferRec).toBeTruthy();
      // Net available = 15 - 12 = 3; Target = 30 -> raw 27 -> ceil multiple 5 => 30.0000
      expect(purchaseRec.recommended_qty).toBe('30.0000');
      expect(purchaseRec.explanation).toMatch(/REORDER_POINT/);

      // Assert zero requisitions created prematurely
      const prsBefore = await app.inject({
        method: 'GET',
        url: '/api/v1/purchasing/requisitions',
        headers: hOwner
      });
      expect(prsBefore.json().data.length).toBe(0);

      // Cannot execute recommendation before approval (422)
      const unapprovedExec = await app.inject({
        method: 'POST',
        url: `/api/v1/scm/recommendations/${purchaseRec.id}/convert`,
        headers: hApprover,
        payload: {}
      });
      expect(unapprovedExec.statusCode).toBe(422);

      // Viewer and planner self-approval both blocked (403)
      const viewerApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/scm/replenishment-runs/${run.id}/decide`,
        headers: hViewer,
        payload: { decision: 'APPROVE' }
      });
      expect(viewerApprove.statusCode).toBe(403);

      const selfApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/scm/replenishment-runs/${run.id}/decide`,
        headers: hPlanner,
        payload: { decision: 'APPROVE' }
      });
      expect(selfApprove.statusCode).toBe(403);

      // 4. Approver approves run -> converts PURCHASE to Purchase Requisition (idempotent) and TRANSFER to Warehouse Transfer
      const approveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/scm/replenishment-runs/${run.id}/decide`,
        headers: hApprover,
        payload: { decision: 'APPROVE', expectedVersion: run.version }
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().data.status).toBe('APPROVED');

      const idempKey = `conv_${crypto.randomUUID()}`;
      const convPr1 = await app.inject({
        method: 'POST',
        url: `/api/v1/scm/recommendations/${purchaseRec.id}/convert`,
        headers: { ...hApprover, 'idempotency-key': idempKey },
        payload: {}
      });
      expect(convPr1.statusCode).toBe(200);
      expect(convPr1.json().data.convertedEntityType).toBe('PURCHASE_REQUISITION');
      const prNumber = convPr1.json().data.convertedDocumentNumber;
      expect(prNumber).toMatch(/^PR-/);

      // Idempotent replay returns exact same PR without error/duplicate
      const convPrReplay = await app.inject({
        method: 'POST',
        url: `/api/v1/scm/recommendations/${purchaseRec.id}/convert`,
        headers: { ...hApprover, 'idempotency-key': idempKey },
        payload: {}
      });
      expect(convPrReplay.statusCode).toBe(200);
      expect(convPrReplay.json().data.convertedDocumentNumber).toBe(prNumber);

      const convTrf = await app.inject({
        method: 'POST',
        url: `/api/v1/scm/recommendations/${transferRec.id}/convert`,
        headers: hOwner,
        payload: {}
      });
      expect(convTrf.statusCode).toBe(200);
      expect(convTrf.json().data.convertedEntityType).toBe('WAREHOUSE_TRANSFER');
      expect(convTrf.json().data.convertedDocumentNumber).toMatch(/^WTRF-/);

      // Verify formal Purchase Requisition actually exists in Purchasing module
      const prsAfter = await app.inject({
        method: 'GET',
        url: '/api/v1/purchasing/requisitions',
        headers: hOwner
      });
      expect(prsAfter.json().data.length).toBe(1);
      expect(prsAfter.json().data[0].requisitionNumber).toBe(prNumber);

      // 5. Supplier Scorecard Evaluation, Supply Risk Scan & Mitigation, CSV Export, Overview & RLS
      const scRes = await app.inject({
        method: 'POST',
        url: '/api/v1/scm/supplier-scorecards/evaluate',
        headers: hPlanner,
        payload: {
          companyId,
          supplierId,
          evaluationPeriod: 'Q4-2026',
          periodStart: '2026-10-01',
          periodEnd: '2026-12-31',
          promisedLeadTimeDays: 7
        }
      });
      expect(scRes.statusCode).toBe(201);
      expect(scRes.json().data.scorecard_number).toMatch(/^SCRD-/);

      const scanRes = await app.inject({
        method: 'POST',
        url: '/api/v1/scm/risks/scan',
        headers: hPlanner,
        payload: { companyId }
      });
      expect(scanRes.statusCode).toBe(200);
      expect(scanRes.json().data.createdCount).toBeGreaterThanOrEqual(2);
      const riskId = scanRes.json().data.createdRisks[0].id;

      const mitRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/scm/risks/${riskId}`,
        headers: hApprover,
        payload: { status: 'MITIGATED', mitigationPlan: 'Emergency PR converted' }
      });
      expect(mitRes.statusCode).toBe(200);
      expect(mitRes.json().data.status).toBe('MITIGATED');

      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/scm/replenishment-runs/${run.id}/export`,
        headers: hViewer
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toMatch(/text\/csv/);
      expect(csvRes.body).toContain(prNumber);

      const ovRes = await app.inject({
        method: 'GET',
        url: '/api/v1/scm/overview',
        headers: hViewer
      });
      expect(ovRes.statusCode).toBe(200);
      expect(ovRes.json().data.metrics.converted_count).toBe(2);

      // Tenant B isolation (FORCE RLS)
      const tenantBIsolated = await app.inject({
        method: 'GET',
        url: `/api/v1/scm/replenishment-runs/${run.id}`,
        headers: hTenantB
      });
      expect(tenantBIsolated.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  }, 15000);
});
