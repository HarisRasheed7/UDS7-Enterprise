'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { migrateUp } = require('../../../database/migrator');
const { closeDbPool, createDbPool, withTransaction } = require('../../../server/src/database');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 40 Live PostgreSQL Bill of Materials (BOM), Revisions, Cycles & MO Traceability', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@bom.test`;
    const password = 'BomSecure#2026!';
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

  test('enforces UOM compatibility, multi-level explosion, cycle rejection, SoD approval, obsolete supersede, MO revision snapshot preservation, CSV export, RBAC & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'bom_owner');
      const engineer = await registerVerifyLogin(app, tokens, 'bom_eng');
      const approver = await registerVerifyLogin(app, tokens, 'bom_app');
      const viewer = await registerVerifyLogin(app, tokens, 'bom_view');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'bom_tenantb');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: {
          name: 'Khyber Engineering Works',
          code: `KHY_${crypto.randomUUID().slice(0, 6)}`,
          defaultCurrency: 'PKR'
        }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Other Works', code: `OTH_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hEng = { authorization: `Bearer ${engineer.accessToken}`, 'x-organization-id': orgId };
      const hApp = { authorization: `Bearer ${approver.accessToken}`, 'x-organization-id': orgId };
      const hViewer = { authorization: `Bearer ${viewer.accessToken}`, 'x-organization-id': orgId };
      const hTenantB = {
        authorization: `Bearer ${tenantBUser.accessToken}`,
        'x-organization-id': orgBId
      };

      await addMemberWithRole(app, hOwner, orgId, engineer.userId, 'INVENTORY_OPERATOR');
      await addMemberWithRole(app, hOwner, orgId, approver.userId, 'FINANCE_MANAGER');
      await addMemberWithRole(app, hOwner, orgId, viewer.userId, 'VIEWER');

      // 1. UOMs (PCS, BOX12, incompatible KG) & Products + Stock Receipt
      const makeUom = async (code, name, uomCategory, isBase) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/master-data/uoms',
          headers: hOwner,
          payload: { code, name, uomCategory, isBase }
        });
        expect(res.statusCode).toBe(201);
        return res.json().data.uom.id;
      };
      const pcsId = await makeUom('PCS', 'Pieces', 'COUNT', true);
      const box12Id = await makeUom('BOX12', 'Box of 12', 'PACKAGING', false);
      const kgId = await makeUom('KG', 'Kilogram', 'WEIGHT', true);

      const convRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms/conversions',
        headers: hOwner,
        payload: { fromUomId: box12Id, toUomId: pcsId, conversionFactor: '12.000000' }
      });
      expect(convRes.statusCode).toBe(201);

      const makeProd = async (sku, name, productType, standardCost) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/master-data/products',
          headers: hOwner,
          payload: {
            sku,
            name,
            productType,
            defaultUomId: pcsId,
            currencyCode: 'PKR',
            standardCost,
            sellingPrice: String(Number(standardCost) * 1.4)
          }
        });
        expect(res.statusCode).toBe(201);
        return res.json().data.product.id;
      };

      const steelId = await makeProd('RM-PIPE', 'Steel Pipe', 'RAW_MATERIAL', '400.0000');
      const screwId = await makeProd('RM-SCREW', 'Brass Screw', 'RAW_MATERIAL', '25.0000');
      const altScrewId = await makeProd(
        'RM-SCREW-SS',
        'Stainless Screw',
        'RAW_MATERIAL',
        '30.0000'
      );
      const frameId = await makeProd(
        'SA-FRAME',
        'Welded Frame Sub-Assembly',
        'STOCK_ITEM',
        '1200.0000'
      );
      const tableId = await makeProd(
        'FG-DESK',
        'Industrial Steel Desk',
        'FINISHED_GOOD',
        '4500.0000'
      );

      const locRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: { code: 'BOM-PLNT', name: 'Islamabad Assembly Plant', locationType: 'WAREHOUSE' }
      });
      expect(locRes.statusCode).toBe(201);
      const locationId = locRes.json().data.location.id;

      const rxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          lines: [
            { productId: steelId, uomId: pcsId, quantity: '10.0000', unitCost: '400.0000' },
            { productId: altScrewId, uomId: pcsId, quantity: '50.0000', unitCost: '30.0000' }
          ]
        }
      });
      expect(rxRes.statusCode).toBe(201);

      // 2. Reject Incompatible UOM (KG for a PCS-based product with no conversion) cleanly -> 422
      const badUomBom = await app.inject({
        method: 'POST',
        url: '/api/v1/bom/headers',
        headers: hEng,
        payload: {
          name: 'Invalid Unit Desk BOM',
          productId: tableId,
          lines: [{ componentProductId: steelId, uomId: kgId, quantity: '2.0000' }]
        }
      });
      expect(badUomBom.statusCode).toBe(422);

      // 3. Create Sub-Assembly BOM (SA-FRAME: 2x RM-PIPE + 10% scrap, CEIL) & Finished BOM (FG-DESK: 1x SA-FRAME + 1x BOX12 RM-SCREW with ALT-SCREW)
      const subBomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/bom/headers',
        headers: hEng,
        payload: {
          bomCode: 'BOM-FRAME',
          name: 'Welded Frame BOM',
          productId: frameId,
          currencyCode: 'PKR',
          revisionCode: 'REV-01',
          submitImmediately: true,
          lines: [
            {
              componentProductId: steelId,
              uomId: pcsId,
              quantity: '2.0000',
              scrapFactorPct: 10,
              roundingMode: 'CEIL'
            }
          ]
        }
      });
      expect(subBomRes.statusCode).toBe(201);
      const subBom = subBomRes.json().data;
      const subRev1Id = subBom.revisions[0].id;

      const fgBomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/bom/headers',
        headers: hEng,
        payload: {
          bomCode: 'BOM-DESK',
          name: 'Industrial Steel Desk BOM',
          productId: tableId,
          currencyCode: 'PKR',
          revisionCode: 'REV-01',
          submitImmediately: true,
          lines: [
            { componentProductId: frameId, uomId: pcsId, quantity: '1.0000' },
            {
              componentProductId: screwId,
              uomId: box12Id,
              quantity: '1.0000',
              substitutes: [{ substituteProductId: altScrewId, priorityRank: 1 }]
            }
          ]
        }
      });
      expect(fgBomRes.statusCode).toBe(201);
      const fgBom = fgBomRes.json().data;
      const fgRev1Id = fgBom.revisions[0].id;

      // 4. Reject Cyclic BOM (adding FG-DESK back inside SA-FRAME must fail cleanly with 422!)
      const cycleRes = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/headers/${subBom.id}/revisions`,
        headers: hEng,
        payload: {
          revisionCode: 'REV-CYC',
          lines: [{ componentProductId: tableId, uomId: pcsId, quantity: '1.0000' }]
        }
      });
      expect(cycleRes.statusCode).toBe(422);

      // 5. Maker-Checker SoD check & Approval Activation
      // Owner cannot self-approve a revision they created!
      const ownerSelfBom = await app.inject({
        method: 'POST',
        url: '/api/v1/bom/headers',
        headers: hOwner,
        payload: {
          name: 'SoD Self-Check BOM',
          productId: screwId,
          submitImmediately: true,
          lines: [{ componentProductId: altScrewId, uomId: pcsId, quantity: '1.0000' }]
        }
      });
      expect(ownerSelfBom.statusCode).toBe(201);
      const ownerRevId = ownerSelfBom.json().data.revisions[0].id;
      const sodBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${ownerRevId}/decide`,
        headers: hOwner,
        payload: { decision: 'APPROVE_AND_ACTIVATE' }
      });
      expect(sodBlocked.statusCode).toBe(403);

      // Separate approver activates SA-FRAME REV-01 and FG-DESK REV-01
      const actSub = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${subRev1Id}/decide`,
        headers: hApp,
        payload: { decision: 'APPROVE_AND_ACTIVATE' }
      });
      expect(actSub.statusCode).toBe(200);
      expect(actSub.json().data.status).toBe('ACTIVE');

      const actFg = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${fgRev1Id}/decide`,
        headers: hApp,
        payload: { decision: 'APPROVE_AND_ACTIVATE' }
      });
      expect(actFg.statusCode).toBe(200);
      expect(actFg.json().data.status).toBe('ACTIVE');

      // 6. Multi-Level BOM Explosion x 5 -> 11 Steel Pipes (10 avail, 1 short) & 60 Screws (0 avail, 60 short, altScrew avail 50)
      const expRes = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${fgRev1Id}/explode`,
        headers: hEng,
        payload: { quantity: '5.0000', locationId }
      });
      expect(expRes.statusCode).toBe(200);
      const exp = expRes.json().data;
      const steelReq = exp.consolidatedComponents.find((c) => c.componentProductId === steelId);
      const screwReq = exp.consolidatedComponents.find((c) => c.componentProductId === screwId);
      expect(steelReq.requiredQty).toBe('11.0000');
      expect(steelReq.shortageQty).toBe('1.0000');
      expect(screwReq.requiredQty).toBe('60.0000');
      expect(screwReq.substitutes[0].availableQty).toBe('50.0000');
      // Cost: 11 * 400 + 60 * 25 = 4400 + 1500 = 5900 PKR
      expect(exp.estimatedTotalCost).toBe('5900.0000');

      // 7. Create REV-02 under FG-DESK & activate -> supersedes REV-01 to OBSOLETE
      const rev2Create = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/headers/${fgBom.id}/revisions`,
        headers: hEng,
        payload: {
          revisionCode: 'REV-02',
          changeNotes: 'Added extra brace pipe',
          submitImmediately: true,
          lines: [
            { componentProductId: frameId, uomId: pcsId, quantity: '1.0000' },
            { componentProductId: screwId, uomId: pcsId, quantity: '16.0000' }
          ]
        }
      });
      expect(rev2Create.statusCode).toBe(201);
      const fgRev2Id = rev2Create.json().data.revisions.find((r) => r.revisionCode === 'REV-02').id;

      const actRev2 = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${fgRev2Id}/decide`,
        headers: hApp,
        payload: { decision: 'APPROVE_AND_ACTIVATE' }
      });
      expect(actRev2.statusCode).toBe(200);

      // Obsolete REV-01 explosion must reject cleanly -> 422
      const expObsolete = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${fgRev1Id}/explode`,
        headers: hEng,
        payload: { quantity: '1.0000' }
      });
      expect(expObsolete.statusCode).toBe(422);

      // 8. Manufacturing Order linked to REV-02 permanently preserves REV-02 snapshot even after REV-03 supersedes it!
      const moRes = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/orders',
        headers: hEng,
        payload: {
          productId: tableId,
          bomRevisionId: fgRev2Id,
          sourceLocationId: locationId,
          destinationLocationId: locationId,
          plannedQty: '2.0000',
          submitImmediately: true
        }
      });
      expect(moRes.statusCode).toBe(201);
      const mo = moRes.json().data;
      expect(mo.bomRevisionId).toBe(fgRev2Id);
      expect(mo.bomRevisionSnapshot.revisionCode).toBe('REV-02');

      await app.inject({
        method: 'POST',
        url: `/api/v1/manufacturing/orders/${mo.id}/decide`,
        headers: hApp,
        payload: { decision: 'APPROVE_AND_RELEASE' }
      });

      const rev3Create = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/headers/${fgBom.id}/revisions`,
        headers: hEng,
        payload: {
          revisionCode: 'REV-03',
          submitImmediately: true,
          lines: [{ componentProductId: steelId, uomId: pcsId, quantity: '5.0000' }]
        }
      });
      const fgRev3Id = rev3Create.json().data.revisions.find((r) => r.revisionCode === 'REV-03').id;
      await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${fgRev3Id}/decide`,
        headers: hApp,
        payload: { decision: 'APPROVE_AND_ACTIVATE' }
      });

      const moAfterRev3 = await app.inject({
        method: 'GET',
        url: `/api/v1/manufacturing/orders/${mo.id}`,
        headers: hEng
      });
      expect(moAfterRev3.statusCode).toBe(200);
      expect(moAfterRev3.json().data.bomRevisionId).toBe(fgRev2Id);
      expect(moAfterRev3.json().data.bomRevisionSnapshot.revisionCode).toBe('REV-02');

      // 9. Audited CSV Export, Viewer RBAC & Cross-Tenant RLS Isolation
      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/bom/revisions/${fgRev3Id}/export?quantity=2`,
        headers: hEng
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.body).toContain('BOM-DESK');

      const viewerDenied = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${fgRev3Id}/explode`,
        headers: hViewer,
        payload: { quantity: '1.0000' }
      });
      expect(viewerDenied.statusCode).toBe(403);

      const tenantBBoms = await app.inject({
        method: 'GET',
        url: '/api/v1/bom/headers',
        headers: hTenantB
      });
      expect(tenantBBoms.statusCode).toBe(200);
      expect(tenantBBoms.json().data).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
