'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { migrateUp } = require('../../../database/migrator');
const { closeDbPool, createDbPool, withTransaction } = require('../../../server/src/database');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 45 Live PostgreSQL Fleet Management, Compliance, Privacy & Cost Rollup', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@fleet.test`;
    const password = 'FleetSecure#2027!';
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
    const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
    const role = (rolesRes.json().data.roles || []).find((r) => r.code === roleCode);
    await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userId}/roles`,
      headers: hOwner,
      payload: { roleId: role.id, organizationId: orgId }
    });
  }

  test('enforces jurisdiction compliance, sensitive driver/location masking, logistics route linkage, SoD expenses, maintenance, CSV & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'flt_owner');
      const operator = await registerVerifyLogin(app, tokens, 'flt_oper');
      const finance = await registerVerifyLogin(app, tokens, 'flt_fin');
      const viewer = await registerVerifyLogin(app, tokens, 'flt_view');
      const tenantB = await registerVerifyLogin(app, tokens, 'flt_tenb');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: {
          name: 'Indus Cold-Chain Fleet',
          code: `ICF_${crypto.randomUUID().slice(0, 6)}`,
          defaultCurrency: 'PKR'
        }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Rival Transport', code: `RTR_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hOperator = {
        authorization: `Bearer ${operator.accessToken}`,
        'x-organization-id': orgId
      };
      const hFinance = {
        authorization: `Bearer ${finance.accessToken}`,
        'x-organization-id': orgId
      };
      const hViewer = { authorization: `Bearer ${viewer.accessToken}`, 'x-organization-id': orgId };
      const hTenantB = {
        authorization: `Bearer ${tenantB.accessToken}`,
        'x-organization-id': orgBId
      };

      await addMemberWithRole(app, hOwner, orgId, operator.userId, 'INVENTORY_OPERATOR');
      await addMemberWithRole(app, hOwner, orgId, finance.userId, 'FINANCE_MANAGER');
      await addMemberWithRole(app, hOwner, orgId, viewer.userId, 'VIEWER');

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-LHR-HUB',
          name: 'Lahore Central Depot',
          warehouseType: 'FULFILLMENT',
          pickingStrategy: 'FIFO'
        }
      });
      expect(whRes.statusCode).toBe(201);
      const locationId = whRes.json().data.locationId;

      const routeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/logistics/routes',
        headers: hOwner,
        payload: {
          routeCode: 'RT-LHR-ISB',
          routeName: 'Lahore M2 Islamabad Corridor',
          originLocationId: locationId,
          destinationZone: 'Islamabad Zone A',
          distanceKm: '380.00',
          estimatedTransitHours: 6,
          baseRatePkr: '22000.0000'
        }
      });
      expect(routeRes.statusCode).toBe(201);
      const routeId = routeRes.json().data.id;

      // 1. Jurisdiction compliance rule blocking expired fitness cert
      const ruleRes = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/compliance-rules',
        headers: hOperator,
        payload: {
          ruleCode: 'PUNJAB-FIT-01',
          jurisdictionCode: 'PK-PUNJAB',
          jurisdictionName: 'Punjab Highway Authority',
          documentType: 'FITNESS_CERT',
          warningDaysBeforeExpiry: 30,
          isMandatory: true,
          blockDispatchOnExpiry: true
        }
      });
      expect(ruleRes.statusCode).toBe(201);

      // 2. Vehicle + Driver + Assignment + expired document blocks dispatch
      const vehRes = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/vehicles',
        headers: hOperator,
        payload: {
          homeLocationId: locationId,
          plateNumber: 'LEA-27-5501',
          make: 'Isuzu',
          model: 'NPR Box Van',
          modelYear: 2026,
          vehicleType: 'TRUCK',
          fuelType: 'DIESEL',
          jurisdictionCode: 'PK-PUNJAB',
          currentOdometerKm: '12000.00',
          acquisitionCostPkr: '6500000.0000'
        }
      });
      expect(vehRes.statusCode).toBe(201);
      const vehicleId = vehRes.json().data.id;
      expect(vehRes.json().data.dispatchBlocked).toBe(true);

      const drvRes = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/drivers',
        headers: hOperator,
        payload: {
          fullName: 'Asif Ali Raza',
          licenseClass: 'HTV',
          licenseExpiryDate: '2029-06-30',
          licenseNumber: 'HTV-LHR-992104',
          nationalId: '35202-7788991-3',
          personalPhone: '+92-300-5544332',
          homeAddress: 'House 12 Block C Gulberg III Lahore'
        }
      });
      expect(drvRes.statusCode).toBe(201);
      const driverId = drvRes.json().data.id;
      // INVENTORY_OPERATOR lacks fleet.driver_sensitive.view -> PII masked!
      expect(drvRes.json().data.sensitiveDataMasked).toBe(true);
      expect(drvRes.json().data.licenseNumber).toBe('***2104');
      expect(drvRes.json().data.nationalId).toBeNull();
      expect(drvRes.json().data.homeAddress).toBeNull();

      // Finance manager WITH fleet.driver_sensitive.view sees full driver record
      const drvFinList = await app.inject({
        method: 'GET',
        url: '/api/v1/fleet/drivers',
        headers: hFinance
      });
      expect(drvFinList.statusCode).toBe(200);
      expect(drvFinList.json().data[0].sensitiveDataMasked).toBe(false);
      expect(drvFinList.json().data[0].licenseNumber).toBe('HTV-LHR-992104');
      expect(drvFinList.json().data[0].nationalId).toBe('35202-7788991-3');

      const assignRes = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/assignments',
        headers: hOperator,
        payload: { vehicleId, driverId }
      });
      expect(assignRes.statusCode).toBe(201);

      // Blocked trip dispatch while compliance doc is missing/expired
      const blockedTrip = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/trips',
        headers: hOperator,
        payload: {
          vehicleId,
          driverId,
          routeId,
          originLabel: 'Lahore Hub',
          destinationLabel: 'Islamabad Zone A',
          startGpsCoords: '31.5204,74.3587',
          liveLocationNote: 'At Ravi Toll Plaza',
          dispatchNow: true
        }
      });
      expect(blockedTrip.statusCode).toBe(422);

      // Renew compliance doc -> dispatch succeeds, GPS masked for operator & visible for owner
      const docRes = await app.inject({
        method: 'POST',
        url: `/api/v1/fleet/vehicles/${vehicleId}/documents`,
        headers: hOperator,
        payload: {
          documentType: 'FITNESS_CERT',
          jurisdictionCode: 'PK-PUNJAB',
          documentNumber: 'FIT-PB-2027-01',
          issueDate: '2027-01-01',
          expiryDate: '2028-01-01',
          renewalCostPkr: '4000.0000'
        }
      });
      expect(docRes.statusCode).toBe(201);

      const tripRes = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/trips',
        headers: { ...hOperator, 'idempotency-key': `trip-${crypto.randomUUID()}` },
        payload: {
          vehicleId,
          driverId,
          routeId,
          originLabel: 'Lahore Hub',
          destinationLabel: 'Islamabad Zone A',
          startGpsCoords: '31.5204,74.3587',
          liveLocationNote: 'Cleared Ravi Toll Plaza',
          dispatchNow: true
        }
      });
      expect(tripRes.statusCode).toBe(201);
      const trip = tripRes.json().data;
      expect(trip.status).toBe('IN_PROGRESS');
      expect(trip.locationMasked).toBe(true);
      expect(trip.startGpsCoords).toBeNull();

      // Complete trip (+380 km -> vehicle odometer 12380.00)
      const completeTrip = await app.inject({
        method: 'POST',
        url: `/api/v1/fleet/trips/${trip.id}/complete`,
        headers: hOperator,
        payload: {
          expectedVersion: trip.version,
          endOdometerKm: '12380.00',
          endGpsCoords: '33.6844,73.0479'
        }
      });
      expect(completeTrip.statusCode).toBe(200);
      expect(completeTrip.json().data.distanceKm).toBe('380.00');

      // Fuel fill logged by operator -> self-approval blocked (403), Finance approves (200)
      const fuelRes = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/fuel-expenses',
        headers: hOperator,
        payload: {
          entryKind: 'FUEL',
          vehicleId,
          driverId,
          tripId: trip.id,
          odometerKm: '12380.00',
          fuelLiters: '38.000',
          unitPricePkr: '275.0000',
          totalAmountPkr: '10450.0000',
          vendorName: 'PSO Motorway M2'
        }
      });
      expect(fuelRes.statusCode).toBe(201);
      const fuelEntry = fuelRes.json().data;

      const selfApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/fleet/fuel-expenses/${fuelEntry.id}/decision`,
        headers: hOperator,
        payload: { decision: 'APPROVE' }
      });
      expect(selfApprove.statusCode).toBe(403);

      const finApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/fleet/fuel-expenses/${fuelEntry.id}/decision`,
        headers: hFinance,
        payload: { expectedVersion: fuelEntry.version, decision: 'APPROVE' }
      });
      expect(finApprove.statusCode).toBe(200);
      expect(finApprove.json().data.status).toBe('APPROVED');

      // Inspection + Maintenance schedule due at 12300 km -> OVERDUE -> complete with cost
      const maintRes = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/maintenance-schedules',
        headers: hOperator,
        payload: {
          vehicleId,
          serviceName: 'Engine Oil & Filters',
          maintenanceType: 'PREVENTIVE',
          nextDueOdometerKm: '12300.00',
          estimatedCostPkr: '7500.0000'
        }
      });
      expect(maintRes.statusCode).toBe(201);
      expect(maintRes.json().data.status).toBe('OVERDUE');

      const maintDone = await app.inject({
        method: 'POST',
        url: `/api/v1/fleet/maintenance-schedules/${maintRes.json().data.id}/complete`,
        headers: hOperator,
        payload: {
          expectedVersion: maintRes.json().data.version,
          actualCostPkr: '8000.0000'
        }
      });
      expect(maintDone.statusCode).toBe(200);
      expect(maintDone.json().data.status).toBe('COMPLETED');

      // Utilization & TCO rollup (4000 doc + 10450 fuel + 8000 maint = 22450.0000 PKR, 380/38 = 10.00 km/L)
      const utilRes = await app.inject({
        method: 'GET',
        url: '/api/v1/fleet/utilization-costs',
        headers: hOwner
      });
      expect(utilRes.statusCode).toBe(200);
      expect(utilRes.json().data[0].fuelEfficiencyKmPerL).toBe('10.00');
      expect(utilRes.json().data[0].totalTcoPkr).toBe('22450.0000');

      const csvRes = await app.inject({
        method: 'GET',
        url: '/api/v1/fleet/utilization-costs/export.csv',
        headers: hOwner
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.payload).toContain('LEA-27-5501');

      // Viewer read-only enforcement + Tenant B RLS isolation
      const viewerMutate = await app.inject({
        method: 'POST',
        url: '/api/v1/fleet/vehicles',
        headers: hViewer,
        payload: {
          homeLocationId: locationId,
          plateNumber: 'VIEW-403',
          make: 'X',
          model: 'Y',
          modelYear: 2026
        }
      });
      expect(viewerMutate.statusCode).toBe(403);

      const crossTenant = await app.inject({
        method: 'GET',
        url: `/api/v1/fleet/vehicles/${vehicleId}`,
        headers: hTenantB
      });
      expect(crossTenant.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
