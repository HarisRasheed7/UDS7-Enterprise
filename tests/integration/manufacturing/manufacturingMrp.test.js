'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { migrateUp } = require('../../../database/migrator');
const { closeDbPool, createDbPool, withTransaction } = require('../../../server/src/database');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 39 Live PostgreSQL Manufacturing, Shop-Floor Execution & MRP Lifecycle', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@mfg.test`;
    const password = 'MfgSecure#2026!';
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

  test('enforces work centers, routings, SoD MO release, reservations, substitution, Inventory Engine issue/output, rework, cancellation release, MRP conversion, Trial Balance & RLS isolation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'mfg_owner');
      const planner = await registerVerifyLogin(app, tokens, 'mfg_planner');
      const approver = await registerVerifyLogin(app, tokens, 'mfg_approver');
      const viewer = await registerVerifyLogin(app, tokens, 'mfg_viewer');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'mfg_tenantb');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: {
          name: 'Indus Manufacturing Ltd',
          code: `IND_${crypto.randomUUID().slice(0, 6)}`,
          defaultCurrency: 'PKR'
        }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Rival Factory', code: `RIV_${crypto.randomUUID().slice(0, 6)}` }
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
      const hViewer = { authorization: `Bearer ${viewer.accessToken}`, 'x-organization-id': orgId };
      const hTenantB = {
        authorization: `Bearer ${tenantBUser.accessToken}`,
        'x-organization-id': orgBId
      };

      await addMemberWithRole(app, hOwner, orgId, planner.userId, 'INVENTORY_OPERATOR');
      await addMemberWithRole(app, hOwner, orgId, approver.userId, 'FINANCE_MANAGER');
      await addMemberWithRole(app, hOwner, orgId, viewer.userId, 'VIEWER');

      // 1. Setup GL Accounts, Fiscal Calendar, Location, UOM & Products
      const makeAccount = async (code, name, type) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts',
          headers: hOwner,
          payload: {
            accountCode: code,
            name,
            accountType: type,
            currencyCode: 'PKR',
            allowDirectPosting: true
          }
        });
        expect(res.statusCode).toBe(201);
        return res.json().data.id;
      };

      const rmAccId = await makeAccount('1410', 'Raw Material Inventory', 'ASSET');
      const wipAccId = await makeAccount('1420', 'Work In Progress Control', 'ASSET');
      const fgAccId = await makeAccount('1430', 'Finished Goods Inventory', 'ASSET');
      const ovhAccId = await makeAccount('5210', 'Manufacturing Overhead Absorption', 'EXPENSE');
      const scrapAccId = await makeAccount('5290', 'Production Scrap Variance', 'EXPENSE');

      const curYear = new Date().getUTCFullYear();
      const curMonth = String(new Date().getUTCMonth() + 1).padStart(2, '0');
      const lastDay = new Date(Date.UTC(curYear, new Date().getUTCMonth() + 1, 0)).getUTCDate();
      const fpRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/periods',
        headers: hOwner,
        payload: {
          periodCode: `${curYear}-${curMonth}`,
          name: `Period ${curYear}-${curMonth}`,
          startDate: `${curYear}-${curMonth}-01`,
          endDate: `${curYear}-${curMonth}-${String(lastDay).padStart(2, '0')}`,
          status: 'OPEN'
        }
      });
      expect(fpRes.statusCode).toBe(201);

      const ctrlRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/manufacturing/control-settings',
        headers: hOwner,
        payload: {
          defaultCurrency: 'PKR',
          rawMaterialAccountId: rmAccId,
          wipAccountId: wipAccId,
          finishedGoodsAccountId: fgAccId,
          overheadAbsorptionAccountId: ovhAccId,
          scrapVarianceAccountId: scrapAccId,
          requireApprovalBeforeRelease: true,
          autoReserveOnRelease: true,
          autoPostGl: true
        }
      });
      expect(ctrlRes.statusCode).toBe(200);

      const locRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: { code: 'PLANT-01', name: 'Lahore Main Plant', locationType: 'WAREHOUSE' }
      });
      expect(locRes.statusCode).toBe(201);
      const locationId = locRes.json().data.location.id;

      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'PCS', name: 'Pieces', uomCategory: 'COUNT', isBase: true }
      });
      expect(uomRes.statusCode).toBe(201);
      const uomId = uomRes.json().data.uom.id;

      const createProd = async (sku, name, productType, standardCost, safetyStockQty = '0') => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/master-data/products',
          headers: hOwner,
          payload: {
            sku,
            name,
            productType,
            defaultUomId: uomId,
            currencyCode: 'PKR',
            standardCost,
            sellingPrice: String(Number(standardCost) * 1.5),
            inventoryConfig: { safetyStockQty }
          }
        });
        expect(res.statusCode).toBe(201);
        return res.json().data.product.id;
      };

      const steelId = await createProd('RM-STEEL', 'Steel Sheet', 'RAW_MATERIAL', '500.0000', '10');
      const alloyId = await createProd('RM-ALLOY', 'Alloy Substitute', 'RAW_MATERIAL', '550.0000');
      const fastenerId = await createProd(
        'RM-BOLT',
        'High-Tensile Bolt',
        'RAW_MATERIAL',
        '100.0000'
      );
      const panelId = await createProd(
        'FG-PANEL',
        'Finished Steel Panel',
        'FINISHED_GOOD',
        '1500.0000'
      );

      // Receive initial raw material stock via Inventory Transaction Engine
      const rxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          referenceCode: 'OPENING-RM',
          lines: [
            { productId: steelId, uomId, quantity: '15.0000', unitCost: '500.0000' },
            { productId: alloyId, uomId, quantity: '12.0000', unitCost: '550.0000' },
            { productId: fastenerId, uomId, quantity: '5.0000', unitCost: '100.0000' }
          ]
        }
      });
      expect(rxRes.statusCode).toBe(201);

      // 2. Work Center & Routing
      const wcRes = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/work-centers',
        headers: hOwner,
        payload: {
          workCenterCode: 'WC-STAMP',
          name: 'Stamping Press Line',
          workCenterType: 'MACHINING',
          locationId,
          hourlyRate: '1200.0000',
          currencyCode: 'PKR'
        }
      });
      expect(wcRes.statusCode).toBe(201);
      const wcId = wcRes.json().data.id;

      const rtRes = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/routings',
        headers: hOwner,
        payload: {
          routingCode: 'RT-PANEL-R1',
          name: 'Panel Fabrication Routing',
          productId: panelId,
          uomId,
          operations: [
            {
              operationSeq: 10,
              operationName: 'Cutting & Pressing',
              workCenterId: wcId,
              setupMinutes: 15,
              runMinutesPerUnit: '12.0000'
            }
          ]
        }
      });
      expect(rtRes.statusCode).toBe(201);
      const routingId = rtRes.json().data.id;

      // 3. Planner creates Manufacturing Order -> Maker-Checker SoD check
      const moCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/orders',
        headers: hPlanner,
        payload: {
          productId: panelId,
          routingId,
          sourceLocationId: locationId,
          destinationLocationId: locationId,
          uomId,
          plannedQty: '10.0000',
          priority: 'HIGH',
          currencyCode: 'PKR',
          submitImmediately: true,
          materials: [
            { componentProductId: steelId, uomId, plannedQty: '10.0000' },
            { componentProductId: fastenerId, uomId, plannedQty: '12.0000' }
          ]
        }
      });
      expect(moCreate.statusCode).toBe(201);
      const mo1 = moCreate.json().data;
      expect(mo1.status).toBe('PENDING_APPROVAL');
      expect(mo1.operations).toHaveLength(1);

      // Give planner temporary approval permission test OR confirm OWNER cannot approve? Wait: planner lacks approve -> 403; also test SoD using OWNER creating vs OWNER self-approving!
      const selfMoRes = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/orders',
        headers: hOwner,
        payload: {
          productId: panelId,
          sourceLocationId: locationId,
          destinationLocationId: locationId,
          plannedQty: '2.0000',
          submitImmediately: true,
          materials: [{ componentProductId: steelId, uomId, plannedQty: '2.0000' }]
        }
      });
      expect(selfMoRes.statusCode).toBe(201);
      const selfMo = selfMoRes.json().data;

      const selfApproveBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${selfMo.id}/decide`,
        headers: hOwner,
        payload: { decision: 'APPROVE_AND_RELEASE' }
      });
      expect(selfApproveBlocked.statusCode).toBe(403);

      // Separate reviewer approves and cancels selfMo so stock stays clean
      const cancelSelf = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${selfMo.id}/cancel`,
        headers: hApprover,
        payload: { reason: 'Duplicate test order cleanup' }
      });
      expect(cancelSelf.statusCode).toBe(200);
      expect(cancelSelf.json().data.status).toBe('CANCELLED');

      // 4. Separate Approver releases mo1 -> reserves 10 steel + 5 available bolts (shortage = 7 bolts)
      const relRes = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo1.id}/decide`,
        headers: hApprover,
        payload: { decision: 'APPROVE_AND_RELEASE' }
      });
      expect(relRes.statusCode).toBe(200);
      const releasedMo1 = relRes.json().data;
      expect(releasedMo1.status).toBe('RELEASED');

      const steelLine = releasedMo1.materials.find((m) => m.componentProductId === steelId);
      const boltLine = releasedMo1.materials.find((m) => m.componentProductId === fastenerId);
      expect(steelLine.reservedQty).toBe('10.0000');
      expect(steelLine.shortageQty).toBe('0.0000');
      expect(boltLine.reservedQty).toBe('5.0000');
      expect(boltLine.shortageQty).toBe('7.0000');
      expect(boltLine.status).toBe('SHORTAGE');

      // Receive 7 more bolts into warehouse so full issue can proceed + substitute Steel with Alloy
      const rx2 = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          lines: [{ productId: fastenerId, uomId, quantity: '7.0000', unitCost: '100.0000' }]
        }
      });
      expect(rx2.statusCode).toBe(201);

      const subRes = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo1.id}/materials/${steelLine.id}/substitute`,
        headers: hPlanner,
        payload: {
          substitutionProductId: alloyId,
          reason: 'Supplier steel delay; engineering approved alloy grade'
        }
      });
      expect(subRes.statusCode).toBe(200);
      const subOrder = subRes.json().data;
      const updatedSteelLine = subOrder.materials.find((m) => m.id === steelLine.id);
      expect(updatedSteelLine.substitutionProductId).toBe(alloyId);
      expect(updatedSteelLine.reservedQty).toBe('10.0000');

      // 5. Issue Materials via Inventory Engine & Post WIP GL Journal
      // Cost: 10 Alloy * 550 = 5500 + 12 Bolts * 100 = 1200 => Total 6700.0000
      const issueRes = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo1.id}/issue-materials`,
        headers: hPlanner,
        payload: {
          lines: [
            { materialLineId: steelLine.id, quantity: '10.0000' },
            { materialLineId: boltLine.id, quantity: '12.0000' }
          ],
          idempotencyKey: 'mfg-issue-mo1-v1'
        }
      });
      expect(issueRes.statusCode).toBe(200);
      const issuedMo1 = issueRes.json().data;
      expect(issuedMo1.status).toBe('IN_PROGRESS');
      expect(issuedMo1.actualMaterialCost).toBe('6700.0000');
      expect(issuedMo1.glIssueJournalId).toBeTruthy();

      // Idempotent replay check
      const issueReplay = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo1.id}/issue-materials`,
        headers: hPlanner,
        payload: {
          lines: [
            { materialLineId: steelLine.id, quantity: '10.0000' },
            { materialLineId: boltLine.id, quantity: '12.0000' }
          ],
          idempotencyKey: 'mfg-issue-mo1-v1'
        }
      });
      expect(issueReplay.statusCode).toBe(200);
      expect(issueReplay.json().data.actualMaterialCost).toBe('6700.0000');

      // 6. Complete Work Center Operation (60 mins @ 1200/hr = 1200.0000) & Request Rework (300 overhead)
      const op1 = issuedMo1.operations[0];
      const opComp = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo1.id}/operations/${op1.id}/complete`,
        headers: hPlanner,
        payload: { actualMinutes: '60.0000', processedQty: '10.0000', scrapQty: '0.0000' }
      });
      expect(opComp.statusCode).toBe(200);
      expect(opComp.json().data.actualOverheadCost).toBe('1200.0000');

      const rwkRes = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo1.id}/rework`,
        headers: hPlanner,
        payload: {
          operationId: op1.id,
          reworkQty: '1.0000',
          addedOverheadCost: '300.0000',
          reason: 'Surface finish polishing required on 1 panel'
        }
      });
      expect(rwkRes.statusCode).toBe(200);
      expect(rwkRes.json().data.actualOverheadCost).toBe('1500.0000');

      // 7. Record Finished Goods Receipt (9 good + 1 wastage/scrap -> Total WIP 6700 + 1500 = 8200 -> 9*820=7380 FG, 820 Scrap)
      const outRes = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo1.id}/record-output`,
        headers: hPlanner,
        payload: {
          outputType: 'FINISHED_GOOD',
          quantity: '9.0000',
          wastageQty: '1.0000',
          closeOrder: true,
          notes: 'Completed batch inspection passed 9 good + 1 scrap'
        }
      });
      expect(outRes.statusCode).toBe(200);
      const closedMo1 = outRes.json().data;
      expect(closedMo1.status).toBe('CLOSED');
      expect(closedMo1.completedQty).toBe('9.0000');
      expect(closedMo1.scrapQty).toBe('1.0000');
      expect(closedMo1.glCompletionJournalId).toBeTruthy();

      // Verify Inventory Balance of Finished Panel increased by 9 via Inventory Transaction Engine
      const balRes = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${panelId}`,
        headers: hOwner
      });
      expect(balRes.statusCode).toBe(200);
      expect(balRes.json().data[0].onHandQty).toBe('9.0000');

      // Verify GL Trial Balance balances cleanly at 0.0000 variance
      const tbRes = await app.inject({
        method: 'GET',
        url: '/api/v1/accounting/trial-balance',
        headers: hApprover
      });
      expect(tbRes.statusCode).toBe(200);
      expect(tbRes.json().data.balanced).toBe(true);

      // 8. Second MO reserves available Steel (15), flags shortage (10), feeds MRP (+10 safety stock => net 20), converts MRP -> Purchase Requisition, then Cancel releases reservation
      const mo2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/orders',
        headers: hPlanner,
        payload: {
          productId: panelId,
          sourceLocationId: locationId,
          destinationLocationId: locationId,
          uomId,
          plannedQty: '25.0000',
          submitImmediately: true,
          materials: [{ componentProductId: steelId, uomId, plannedQty: '25.0000' }]
        }
      });
      expect(mo2Res.statusCode).toBe(201);
      const mo2 = mo2Res.json().data;

      const relMo2 = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo2.id}/decide`,
        headers: hApprover,
        payload: { decision: 'APPROVE_AND_RELEASE' }
      });
      expect(relMo2.statusCode).toBe(200);
      expect(relMo2.json().data.materials[0].reservedQty).toBe('15.0000');
      expect(relMo2.json().data.materials[0].shortageQty).toBe('10.0000');

      const mrpRes = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/mrp/runs',
        headers: hPlanner,
        payload: { planningHorizonDays: 30, includeSalesOrders: true, includeSafetyStock: true }
      });
      expect(mrpRes.statusCode).toBe(201);
      const mrpRun = mrpRes.json().data;
      const steelSug = mrpRun.suggestions.find((s) => s.productId === steelId);
      expect(steelSug).toBeDefined();
      expect(steelSug.netRequirementQty).toBe('20.0000');

      const convRes = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/mrp/suggestions/${steelSug.id}/convert`,
        headers: hApprover,
        payload: { destinationLocationId: locationId }
      });
      expect(convRes.statusCode).toBe(200);
      expect(convRes.json().data.status).toBe('CONVERTED');
      expect(convRes.json().data.convertedEntityType).toBe('PURCHASE_REQUISITION');

      // Cancel mo2 -> must atomically release reserved 15 Steel back to availableQty = 15.0000
      const cancelMo2 = await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo2.id}/cancel`,
        headers: hApprover,
        payload: { reason: 'Superseded by external procurement schedule' }
      });
      expect(cancelMo2.statusCode).toBe(200);

      const steelBalAfterCancel = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${steelId}`,
        headers: hOwner
      });
      expect(steelBalAfterCancel.statusCode).toBe(200);
      expect(steelBalAfterCancel.json().data[0].reservedQty).toBe('0.0000');
      expect(steelBalAfterCancel.json().data[0].availableQty).toBe('15.0000');

      // 9. Viewer RBAC Denial & Tenant B RLS Isolation
      const viewerDenied = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/mrp/runs',
        headers: hViewer,
        payload: { planningHorizonDays: 14 }
      });
      expect(viewerDenied.statusCode).toBe(403);

      const tenantBOrders = await app.inject({
        method: 'GET',
        url: '/api/v1/manufacturing/orders',
        headers: hTenantB
      });
      expect(tenantBOrders.statusCode).toBe(200);
      expect(tenantBOrders.json().data).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
