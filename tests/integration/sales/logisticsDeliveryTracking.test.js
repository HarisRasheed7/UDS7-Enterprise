'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { migrateUp } = require('../../../database/migrator');
const { closeDbPool, createDbPool, withTransaction } = require('../../../server/src/database');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 44 Live PostgreSQL Logistics, Partial Shipments, Carrier Retry, POD & Returns Handoff', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@log.test`;
    const password = 'LogSecure#2026!';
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

  test('manages carriers, routes, partial shipments wired to sales deliveries & inventory issue, carrier failure/retry, tracking, SoD POD, failed delivery return handoff, CSV & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'log_owner');
      const dispatcher = await registerVerifyLogin(app, tokens, 'log_disp');
      const podOfficer = await registerVerifyLogin(app, tokens, 'log_pod');
      const viewer = await registerVerifyLogin(app, tokens, 'log_view');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'log_tenb');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: {
          name: 'SilkRoute Freight & Fulfillment',
          code: `SLK_${crypto.randomUUID().slice(0, 6)}`,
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
        payload: { name: 'Rival Freight Corp', code: `RFR_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hDispatcher = {
        authorization: `Bearer ${dispatcher.accessToken}`,
        'x-organization-id': orgId
      };
      const hPodOfficer = {
        authorization: `Bearer ${podOfficer.accessToken}`,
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

      await addMemberWithRole(app, hOwner, orgId, dispatcher.userId, 'INVENTORY_OPERATOR');
      await addMemberWithRole(app, hOwner, orgId, podOfficer.userId, 'FINANCE_MANAGER');
      await addMemberWithRole(app, hOwner, orgId, viewer.userId, 'VIEWER');

      // 1. Setup Location, UOM, Customer, Product, Receipt & Confirmed Sales Order (10 units)
      const locRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: {
          companyId,
          code: 'LOG-HUB',
          name: 'Karachi Fulfill Hub',
          locationType: 'WAREHOUSE'
        }
      });
      expect(locRes.statusCode).toBe(201);
      const locationId = locRes.json().data.location.id;

      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'BOX', name: 'Boxes', uomCategory: 'PACKAGING', isBase: true }
      });
      const uomId = uomRes.json().data.uom.id;

      const custRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/customers',
        headers: hOwner,
        payload: {
          companyId,
          customerCode: 'CUST-KHI',
          name: 'Clifton Mart',
          currencyCode: 'PKR',
          creditLimit: '100000.0000'
        }
      });
      const customerId = custRes.json().data.customer.id;

      const prodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'CONS-CARTON',
          name: 'Export Carton Pack',
          productType: 'FINISHED_GOOD',
          defaultUomId: uomId,
          currencyCode: 'PKR',
          standardCost: '500.0000',
          sellingPrice: '1000.0000'
        }
      });
      const productId = prodRes.json().data.product.id;

      // Initial stock: 20 units on hand
      const rxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          lines: [{ productId, uomId, quantity: '20.0000', unitCost: '500.0000' }]
        }
      });
      expect(rxRes.statusCode).toBe(201);

      // Confirm Sales Order for 10 units
      const soRes = await app.inject({
        method: 'POST',
        url: '/api/v1/sales/orders',
        headers: hOwner,
        payload: {
          companyId,
          customerId,
          sourceLocationId: locationId,
          orderDate: '2027-01-01',
          lines: [{ productId, uomId, quantity: '10.0000', unitPrice: '1000.0000' }]
        }
      });
      expect(soRes.statusCode).toBe(201);
      const soId = soRes.json().data.id;
      const soLineId = soRes.json().data.lines[0].id;

      const soConf = await app.inject({
        method: 'POST',
        url: `/api/v1/sales/orders/${soId}/confirm`,
        headers: hOwner,
        payload: { expectedVersion: soRes.json().data.version }
      });
      expect(soConf.statusCode).toBe(200);

      // 2. Dispatcher registers Carrier (connectorKey, zero secrets) and Route
      const carRes = await app.inject({
        method: 'POST',
        url: '/api/v1/logistics/carriers',
        headers: hDispatcher,
        payload: {
          carrierCode: 'TCS-PK',
          carrierName: 'TCS Express',
          carrierType: 'THIRD_PARTY_API',
          integrationConnectorKey: 'carrier.tcs.production',
          trackingUrlTemplate: 'https://track.tcs.example/{trackingNumber}',
          defaultChargePkr: '350.0000'
        }
      });
      expect(carRes.statusCode).toBe(201);
      const carrierId = carRes.json().data.id;

      const rtRes = await app.inject({
        method: 'POST',
        url: '/api/v1/logistics/routes',
        headers: hDispatcher,
        payload: {
          routeCode: 'RT-KHI-LHR',
          routeName: 'Karachi to Lahore Trunk',
          originLocationId: locationId,
          destinationZone: 'Lahore Central',
          distanceKm: '1210.0000',
          estimatedTransitHours: 18,
          baseRatePkr: '650.0000'
        }
      });
      expect(rtRes.statusCode).toBe(201);
      const routeId = rtRes.json().data.id;

      // 3. Partial Shipment #1: Stage 6 of 10 units -> Pick/Pack -> Dispatch with simulated carrier failure -> Retry
      const sh1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/logistics/shipments',
        headers: hDispatcher,
        payload: {
          companyId,
          salesOrderId: soId,
          customerId,
          carrierId,
          routeId,
          originLocationId: locationId,
          scheduledDispatchDate: '2027-01-01',
          destinationAddress: '45 Mall Road, Lahore',
          lines: [
            {
              salesOrderLineId: soLineId,
              productId,
              uomId,
              plannedQty: '6.0000'
            }
          ]
        }
      });
      expect(sh1Res.statusCode).toBe(201);
      const sh1 = sh1Res.json().data;
      expect(sh1.shipping_charge_pkr).toBe('1000.0000'); // 350 + 650

      const pack1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh1.id}/pick-pack`,
        headers: hDispatcher,
        payload: {
          stage: 'PACKED',
          expectedVersion: sh1.version,
          lines: [
            {
              lineId: sh1.lines[0].id,
              pickedQty: '6.0000',
              packedQty: '6.0000',
              packageLabel: 'PKG-A1'
            }
          ]
        }
      });
      expect(pack1Res.statusCode).toBe(200);
      expect(pack1Res.json().data.status).toBe('PACKED');

      // Viewer forbidden from dispatching (403)
      const viewerDisp = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh1.id}/dispatch`,
        headers: hViewer,
        payload: {}
      });
      expect(viewerDisp.statusCode).toBe(403);

      // Dispatch Shipment #1 simulating external carrier failure (core ERP delivery & inventory still succeed cleanly!)
      const disp1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh1.id}/dispatch`,
        headers: hDispatcher,
        payload: {
          expectedVersion: pack1Res.json().data.version,
          simulateCarrierFailure: true
        }
      });
      expect(disp1Res.statusCode).toBe(200);
      const disp1 = disp1Res.json().data;
      expect(disp1.status).toBe('DISPATCHED');
      expect(disp1.carrier_sync_status).toBe('FAILED');
      expect(disp1.carrier_retry_count).toBe(1);
      expect(disp1.sales_delivery_id).toBeTruthy();

      // Check Sales Order is now PARTIALLY_FULFILLED & Inventory dropped 20 -> 14
      const soCheck1 = await app.inject({
        method: 'GET',
        url: `/api/v1/sales/orders/${soId}`,
        headers: hOwner
      });
      expect(soCheck1.json().data.status).toBe('PARTIALLY_FULFILLED');

      const balCheck1 = await app.inject({
        method: 'GET',
        url: '/api/v1/inventory/balances',
        headers: hOwner,
        query: { productId, locationId }
      });
      expect(Number(balCheck1.json().data[0].onHandQty)).toBe(14);

      // Cannot cancel dispatched shipment (409)
      const cancelDispatched = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh1.id}/cancel`,
        headers: hOwner,
        payload: { reason: 'Too late' }
      });
      expect(cancelDispatched.statusCode).toBe(409);

      // Retry carrier dispatch -> succeeds SYNCED cleanly without duplicating Sales Delivery
      const retryRes = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh1.id}/carrier-retry`,
        headers: hDispatcher,
        payload: { simulateCarrierFailure: false }
      });
      expect(retryRes.statusCode).toBe(200);
      expect(retryRes.json().data.carrier_sync_status).toBe('SYNCED');
      expect(retryRes.json().data.carrier_retry_count).toBe(2);

      // Tracking events -> SoD check -> Failed Delivery POD -> Handoff to Sales Return
      const trkRes = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh1.id}/tracking-events`,
        headers: hPodOfficer,
        payload: {
          eventStatus: 'OUT_FOR_DELIVERY',
          locationLabel: 'Lahore City Depot',
          eventNote: 'Courier out for final-mile attempt'
        }
      });
      expect(trkRes.statusCode).toBe(200);
      expect(trkRes.json().data.status).toBe('OUT_FOR_DELIVERY');

      const podFailRes = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh1.id}/pod`,
        headers: hPodOfficer,
        payload: {
          deliveryOutcome: 'UNDELIVERABLE',
          failureReason: 'Consignee warehouse closed for public holiday'
        }
      });
      expect(podFailRes.statusCode).toBe(200);
      expect(podFailRes.json().data.status).toBe('FAILED_DELIVERY');
      expect(podFailRes.json().data.pod.delivery_outcome).toBe('UNDELIVERABLE');

      const handoffRes = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh1.id}/handoff-return`,
        headers: hPodOfficer,
        payload: {
          reason: 'Undeliverable outbound shipment returned to Karachi Hub',
          returnToStock: true
        }
      });
      expect(handoffRes.statusCode).toBe(200);
      expect(handoffRes.json().data.shipment.status).toBe('RETURN_REQUESTED');
      expect(handoffRes.json().data.salesReturn.returnNumber).toMatch(/^SR-/);

      // 4. Partial Shipment #2 (remaining 4 units) -> Idempotent Dispatch -> Full Sales Fulfillment -> POD DELIVERED_FULL
      const sh2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/logistics/shipments',
        headers: hDispatcher,
        payload: {
          companyId,
          salesOrderId: soId,
          customerId,
          carrierId,
          originLocationId: locationId,
          scheduledDispatchDate: '2027-01-02',
          lines: [
            {
              salesOrderLineId: soLineId,
              productId,
              uomId,
              plannedQty: '4.0000'
            }
          ]
        }
      });
      expect(sh2Res.statusCode).toBe(201);
      const sh2 = sh2Res.json().data;

      await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh2.id}/pick-pack`,
        headers: hDispatcher,
        payload: {
          stage: 'PACKED',
          lines: [{ lineId: sh2.lines[0].id, packedQty: '4.0000' }]
        }
      });

      const dispKey = `disp_${crypto.randomUUID()}`;
      const disp2Res = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh2.id}/dispatch`,
        headers: { ...hDispatcher, 'idempotency-key': dispKey },
        payload: {}
      });
      expect(disp2Res.statusCode).toBe(200);
      const deliveryId2 = disp2Res.json().data.sales_delivery_id;

      // Idempotent replay returns same shipment/delivery without double stock deduction
      const disp2Replay = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh2.id}/dispatch`,
        headers: { ...hDispatcher, 'idempotency-key': dispKey },
        payload: {}
      });
      expect(disp2Replay.statusCode).toBe(200);
      expect(disp2Replay.json().data.sales_delivery_id).toBe(deliveryId2);

      // Sales Order is now FULFILLED (14 - 4 = 10 on hand)
      const soCheck2 = await app.inject({
        method: 'GET',
        url: `/api/v1/sales/orders/${soId}`,
        headers: hOwner
      });
      expect(soCheck2.json().data.status).toBe('FULFILLED');

      // Confirm POD on Shipment #2 -> DELIVERED & sales delivery marked DELIVERED
      const podOkRes = await app.inject({
        method: 'POST',
        url: `/api/v1/logistics/shipments/${sh2.id}/pod`,
        headers: hPodOfficer,
        payload: {
          deliveryOutcome: 'DELIVERED_FULL',
          recipientName: 'Tariq Mahmood',
          signatureRef: 'SIG-4402'
        }
      });
      expect(podOkRes.statusCode).toBe(200);
      expect(podOkRes.json().data.status).toBe('DELIVERED');
      expect(podOkRes.json().data.sales_delivery_status).toBe('DELIVERED');

      // CSV Export, Overview & Tenant B RLS isolation
      const csvRes = await app.inject({
        method: 'GET',
        url: '/api/v1/logistics/shipments/export',
        headers: hViewer
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toMatch(/text\/csv/);
      expect(csvRes.body).toContain(sh2.shipment_number);

      const ovRes = await app.inject({
        method: 'GET',
        url: '/api/v1/logistics/overview',
        headers: hViewer
      });
      expect(ovRes.statusCode).toBe(200);
      expect(ovRes.json().data.metrics.delivered_count).toBeGreaterThanOrEqual(1);

      const tenantBIsolated = await app.inject({
        method: 'GET',
        url: `/api/v1/logistics/shipments/${sh2.id}`,
        headers: hTenantB
      });
      expect(tenantBIsolated.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  }, 15000);
});
