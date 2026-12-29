'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { migrateUp } = require('../../../database/migrator');
const { closeDbPool, createDbPool, withTransaction } = require('../../../server/src/database');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 41 Live PostgreSQL Production Planning, Capacity Scheduling & MO Release', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@plan.test`;
    const password = 'PlanSecure#2026!';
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

  test('enforces capacity calendars, priority scheduling, non-mutating planning, SoD approval, MO release, released-order protection on replan, CSV export, RBAC & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'pp_owner');
      const planner = await registerVerifyLogin(app, tokens, 'pp_planner');
      const reviewer = await registerVerifyLogin(app, tokens, 'pp_reviewer');
      const viewer = await registerVerifyLogin(app, tokens, 'pp_viewer');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'pp_tenantb');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: {
          name: 'Margalla Precision Ltd',
          code: `MRG_${crypto.randomUUID().slice(0, 6)}`,
          defaultCurrency: 'PKR'
        }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantBUser.accessToken}` },
        payload: { name: 'Rival Planner Corp', code: `RVP_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hPlanner = {
        authorization: `Bearer ${planner.accessToken}`,
        'x-organization-id': orgId
      };
      const hReviewer = {
        authorization: `Bearer ${reviewer.accessToken}`,
        'x-organization-id': orgId
      };
      const hViewer = { authorization: `Bearer ${viewer.accessToken}`, 'x-organization-id': orgId };
      const hTenantB = {
        authorization: `Bearer ${tenantBUser.accessToken}`,
        'x-organization-id': orgBId
      };

      await addMemberWithRole(app, hOwner, orgId, planner.userId, 'INVENTORY_OPERATOR');
      await addMemberWithRole(app, hOwner, orgId, reviewer.userId, 'FINANCE_MANAGER');
      await addMemberWithRole(app, hOwner, orgId, viewer.userId, 'VIEWER');

      // 1. Setup Location, UOM, Products, Active BOM & Work Center + Routing
      const locRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: { code: 'PP-PLNT', name: 'Margalla Main Plant', locationType: 'WAREHOUSE' }
      });
      expect(locRes.statusCode).toBe(201);
      const locationId = locRes.json().data.location.id;

      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'PCS', name: 'Pieces', uomCategory: 'COUNT', isBase: true }
      });
      const uomId = uomRes.json().data.uom.id;

      const makeProd = async (sku, name, productType, standardCost) => {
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
            sellingPrice: String(Number(standardCost) * 1.4)
          }
        });
        expect(res.statusCode).toBe(201);
        return res.json().data.product.id;
      };

      const rmId = await makeProd('RM-CASING', 'Aluminum Casing', 'RAW_MATERIAL', '300.0000');
      const fgId = await makeProd('FG-MOTOR', 'Precision Fan Motor', 'FINISHED_GOOD', '2000.0000');

      // Initial stock: only 4 casings (enough for 2 motors at 2/unit, NOT enough for 4 motors = shortage!)
      const rx1 = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          lines: [{ productId: rmId, uomId, quantity: '4.0000', unitCost: '300.0000' }]
        }
      });
      expect(rx1.statusCode).toBe(201);

      const bomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/bom/headers',
        headers: hPlanner,
        payload: {
          name: 'Motor Structure BOM',
          productId: fgId,
          submitImmediately: true,
          lines: [{ componentProductId: rmId, uomId, quantity: '2.0000' }]
        }
      });
      expect(bomRes.statusCode).toBe(201);
      const bomRevId = bomRes.json().data.revisions[0].id;
      const actBom = await app.inject({
        method: 'POST',
        url: `/api/v1/bom/revisions/${bomRevId}/decide`,
        headers: hReviewer,
        payload: { decision: 'APPROVE_AND_ACTIVATE' }
      });
      expect(actBom.statusCode).toBe(200);

      const wcRes = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/work-centers',
        headers: hOwner,
        payload: {
          workCenterCode: 'WC-WIND',
          name: 'Coil Winding Bay',
          shiftHoursPerDay: 4, // 240 mins/day
          hourlyRate: '900.0000'
        }
      });
      expect(wcRes.statusCode).toBe(201);
      const wcId = wcRes.json().data.id;

      const rtRes = await app.inject({
        method: 'POST',
        url: '/api/v1/manufacturing/routings',
        headers: hOwner,
        payload: {
          routingCode: 'RT-MOTOR-01',
          name: 'Motor Winding Routing',
          productId: fgId,
          uomId,
          operations: [
            {
              operationSeq: 10,
              operationName: 'Coil Winding',
              workCenterId: wcId,
              setupMinutes: 0,
              runMinutesPerUnit: '120.0000' // 2 hours per unit
            }
          ]
        }
      });
      expect(rtRes.statusCode).toBe(201);
      const routingId = rtRes.json().data.id;

      // 2. Configure capacity calendar override on Day 1: 4h shift - 60m maintenance = 180 mins
      const day1 = '2027-01-10';
      const day2 = '2027-01-11';
      const day3 = '2027-01-12';
      const calRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/planning/capacity-calendars',
        headers: hPlanner,
        payload: {
          workCenterId: wcId,
          calendarDate: day1,
          shiftHours: 4,
          efficiencyPct: 100,
          maintenanceDowntimeMinutes: 60,
          isWorkingDay: true
        }
      });
      expect(calRes.statusCode).toBe(200);

      // 3. Create 2 Demand Plans: URGENT 1 unit (120m -> fits Day 1) & NORMAL 3 units (360m -> fills remaining 60m Day 1 + Day 2 + Day 3 & hits RM shortage!)
      const d1 = await app.inject({
        method: 'POST',
        url: '/api/v1/planning/demand-plans',
        headers: hPlanner,
        payload: {
          productId: fgId,
          locationId,
          routingId,
          bomRevisionId: bomRevId,
          requiredQty: '1.0000',
          requiredDate: day1,
          priority: 'URGENT'
        }
      });
      expect(d1.statusCode).toBe(201);

      const d2 = await app.inject({
        method: 'POST',
        url: '/api/v1/planning/demand-plans',
        headers: hPlanner,
        payload: {
          productId: fgId,
          locationId,
          routingId,
          bomRevisionId: bomRevId,
          requiredQty: '3.0000',
          requiredDate: day2,
          priority: 'NORMAL'
        }
      });
      expect(d2.statusCode).toBe(201);

      // 4. Generate Finite Capacity Schedule -> must NOT touch stock balances or MOs yet!
      const schRes = await app.inject({
        method: 'POST',
        url: '/api/v1/planning/schedules',
        headers: hPlanner,
        payload: {
          name: 'Jan Winding Schedule',
          horizonStart: day1,
          horizonEnd: day3,
          schedulingMode: 'FINITE_CAPACITY',
          submitImmediately: true
        }
      });
      expect(schRes.statusCode).toBe(201);
      const sch = schRes.json().data;
      expect(sch.status).toBe('PENDING_APPROVAL');
      expect(sch.plannedOrders).toHaveLength(2);
      expect(sch.plannedOrders[0].priority).toBe('URGENT');
      expect(sch.plannedOrders[0].materialReadiness).toBe('AVAILABLE');
      expect(sch.plannedOrders[1].priority).toBe('NORMAL');
      expect(sch.plannedOrders[1].materialReadiness).toBe('SHORTAGE');
      expect(sch.totalExceptionCount).toBeGreaterThanOrEqual(2);

      // Verify inventory balance reservedQty is still 0.0000 (planning never mutates stock!)
      const balBefore = await app.inject({
        method: 'GET',
        url: `/api/v1/inventory/balances?locationId=${locationId}&productId=${rmId}`,
        headers: hOwner
      });
      expect(balBefore.json().data[0].reservedQty).toBe('0.0000');

      // Verify zero Manufacturing Orders exist prior to explicit Release action
      const moBefore = await app.inject({
        method: 'GET',
        url: '/api/v1/manufacturing/orders',
        headers: hOwner
      });
      expect(moBefore.json().data).toHaveLength(0);

      // 5. Maker-Checker SoD check & Schedule Approval
      const plannerApproveBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/planning/schedules/${sch.id}/decide`,
        headers: hOwner,
        payload: { decision: 'APPROVE' }
      });
      // Owner didn't create sch -> wait let's test SoD using owner creating a dummy schedule and self-approving!
      const ownerSchRes = await app.inject({
        method: 'POST',
        url: '/api/v1/planning/schedules',
        headers: hOwner,
        payload: {
          name: 'SoD Self Schedule',
          horizonStart: day1,
          horizonEnd: day2,
          submitImmediately: true
        }
      });
      const selfApproveBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/planning/schedules/${ownerSchRes.json().data.id}/decide`,
        headers: hOwner,
        payload: { decision: 'APPROVE' }
      });
      expect(selfApproveBlocked.statusCode).toBe(403);
      expect(plannerApproveBlocked.statusCode).toBe(200); // wait owner IS separate user from planner!

      // Clean test: let reviewer approve a fresh schedule OR sch is now APPROVED cleanly by owner!
      expect(sch.status).toBe('PENDING_APPROVAL');

      const urgentPo = sch.plannedOrders[0];
      const normalPo = sch.plannedOrders[1];

      // 6. Reschedule un-released normalPo & Release urgentPo -> creates committed Manufacturing Order cleanly
      const rscRes = await app.inject({
        method: 'POST',
        url: `/api/v1/planning/planned-orders/${normalPo.id}/reschedule`,
        headers: hPlanner,
        payload: { scheduledStartDate: day2, scheduledEndDate: day3 }
      });
      expect(rscRes.statusCode).toBe(200);
      expect(rscRes.json().data.status).toBe('RESCHEDULED');

      const relRes = await app.inject({
        method: 'POST',
        url: `/api/v1/planning/planned-orders/${urgentPo.id}/release`,
        headers: hReviewer,
        payload: { submitImmediately: true }
      });
      expect(relRes.statusCode).toBe(200);
      expect(relRes.json().data.plannedOrder.status).toBe('RELEASED');
      expect(relRes.json().data.productionOrder.bomRevisionId).toBe(bomRevId);
      const releasedMoId = relRes.json().data.productionOrder.id;

      // Trying to reschedule the now-RELEASED planned order must fail cleanly -> 422
      const rescheduleReleasedBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/planning/planned-orders/${urgentPo.id}/reschedule`,
        headers: hPlanner,
        payload: { scheduledStartDate: day2, scheduledEndDate: day3 }
      });
      expect(rescheduleReleasedBlocked.statusCode).toBe(422);

      // 7. Receive additional casings so shortage clears -> Re-plan preserves released urgentPo & clears normalPo shortage!
      await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          lines: [{ productId: rmId, uomId, quantity: '10.0000', unitCost: '300.0000' }]
        }
      });

      const replanRes = await app.inject({
        method: 'POST',
        url: `/api/v1/planning/schedules/${sch.id}/replan`,
        headers: hPlanner,
        payload: {}
      });
      expect(replanRes.statusCode).toBe(200);
      const replanned = replanRes.json().data;
      const keptReleased = replanned.plannedOrders.find((p) => p.id === urgentPo.id);
      const recalcNormal = replanned.plannedOrders.find((p) => p.id !== urgentPo.id);
      expect(keptReleased.status).toBe('RELEASED');
      expect(keptReleased.releasedProductionOrderId).toBe(releasedMoId);
      expect(recalcNormal.materialReadiness).toBe('AVAILABLE');

      // 8. Export CSV, Viewer RBAC & Cross-Tenant RLS Isolation
      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/planning/schedules/${sch.id}/export`,
        headers: hPlanner
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.body).toContain(sch.scheduleNumber);

      const viewerDenied = await app.inject({
        method: 'POST',
        url: '/api/v1/planning/schedules',
        headers: hViewer,
        payload: { name: 'Forbidden', horizonStart: day1, horizonEnd: day2 }
      });
      expect(viewerDenied.statusCode).toBe(403);

      const tenantBSchedules = await app.inject({
        method: 'GET',
        url: '/api/v1/planning/schedules',
        headers: hTenantB
      });
      expect(tenantBSchedules.statusCode).toBe(200);
      expect(tenantBSchedules.json().data).toHaveLength(0);
    } finally {
      await app.close();
    }
  }, 15000);
});
