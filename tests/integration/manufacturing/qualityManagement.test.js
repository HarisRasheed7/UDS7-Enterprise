'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const { migrateUp } = require('../../../database/migrator');
const { closeDbPool, createDbPool, withTransaction } = require('../../../server/src/database');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 42 Live PostgreSQL Quality Management, Stock Holds, SoD, NCR & CAPA', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@quality.test`;
    const password = 'QualitySecure#2026!';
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

  test('enforces inspection tolerances, SoD disposition, lot quarantine/hold blocking stock issue & reserve, restricted override, NCR/CAPA closure, COA, CSV export & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'qm_owner');
      const inspector = await registerVerifyLogin(app, tokens, 'qm_insp');
      const approver = await registerVerifyLogin(app, tokens, 'qm_appr');
      const viewer = await registerVerifyLogin(app, tokens, 'qm_view');
      const tenantBUser = await registerVerifyLogin(app, tokens, 'qm_tenb');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: {
          name: 'Indus Pharma & Precision QC',
          code: `IND_${crypto.randomUUID().slice(0, 6)}`,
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
        payload: { name: 'Rival Quality Corp', code: `RQC_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hInspector = {
        authorization: `Bearer ${inspector.accessToken}`,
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

      await addMemberWithRole(app, hOwner, orgId, inspector.userId, 'INVENTORY_OPERATOR');
      await addMemberWithRole(app, hOwner, orgId, approver.userId, 'FINANCE_MANAGER');
      await addMemberWithRole(app, hOwner, orgId, viewer.userId, 'VIEWER');

      // 1. Setup Location, Warehouse, UOM, Product, Two Batches + Stock Receipt
      const locRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/locations',
        headers: hOwner,
        payload: {
          companyId,
          code: 'QM-WH1',
          name: 'Main QC Warehouse',
          locationType: 'WAREHOUSE'
        }
      });
      expect(locRes.statusCode).toBe(201);
      const locationId = locRes.json().data.location.id;

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          locationId,
          code: 'WH-QM-01',
          name: 'Receiving & QC Warehouse',
          lotTrackingEnabled: true
        }
      });
      expect(whRes.statusCode).toBe(201);
      const warehouseId = whRes.json().data.id;

      const uomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/uoms',
        headers: hOwner,
        payload: { code: 'PCS', name: 'Pieces', uomCategory: 'COUNT', isBase: true }
      });
      const uomId = uomRes.json().data.uom.id;

      const prodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/master-data/products',
        headers: hOwner,
        payload: {
          sku: 'CHEM-VIAL-10ML',
          name: 'Sterile Glass Vial 10ml',
          productType: 'RAW_MATERIAL',
          defaultUomId: uomId,
          currencyCode: 'PKR',
          standardCost: '150.0000',
          sellingPrice: '220.0000',
          trackingType: 'BATCH'
        }
      });
      expect(prodRes.statusCode).toBe(201);
      const productId = prodRes.json().data.product.id;

      // Register warehouse lots
      const lotFailRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses/lots',
        headers: hOwner,
        payload: {
          productId,
          batchNumber: 'LOT-FAIL-01',
          qcStatus: 'RELEASED'
        }
      });
      expect(lotFailRes.statusCode).toBe(201);
      const lotFailId = lotFailRes.json().data.id;

      const lotPassRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses/lots',
        headers: hOwner,
        payload: {
          productId,
          batchNumber: 'LOT-PASS-01',
          qcStatus: 'RELEASED'
        }
      });
      expect(lotPassRes.statusCode).toBe(201);
      const lotPassId = lotPassRes.json().data.id;

      // Receive stock for both lots into locationId
      const rxRes = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/receipt',
        headers: hOwner,
        payload: {
          destinationLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          lines: [
            {
              productId,
              uomId,
              quantity: '20.0000',
              unitCost: '150.0000',
              batchNumber: 'LOT-FAIL-01'
            },
            {
              productId,
              uomId,
              quantity: '20.0000',
              unitCost: '150.0000',
              batchNumber: 'LOT-PASS-01'
            }
          ]
        }
      });
      expect(rxRes.statusCode).toBe(201);

      // 2. Inspector creates Inspection Plan with numeric, boolean & visual checkpoints
      const planRes = await app.inject({
        method: 'POST',
        url: '/api/v1/quality/plans',
        headers: hInspector,
        payload: {
          companyId,
          planName: 'Incoming Glass Vial QC Plan',
          inspectionStage: 'INCOMING',
          productId,
          samplingType: 'PERCENTAGE',
          sampleSizeValue: '25.0000',
          aqlPercent: '0.0000',
          autoHoldOnFail: true,
          checkpoints: [
            {
              lineNo: 1,
              checkpointCode: 'DIA-01',
              checkpointName: 'Neck Diameter mm',
              checkType: 'NUMERIC_RANGE',
              minValue: '19.8000',
              maxValue: '20.2000',
              targetValue: '20.0000',
              isCritical: true
            },
            {
              lineNo: 2,
              checkpointCode: 'CRK-01',
              checkpointName: 'Zero Micro-Cracks',
              checkType: 'BOOLEAN_PASS_FAIL',
              expectedBoolean: true,
              isCritical: true
            },
            {
              lineNo: 3,
              checkpointCode: 'CLR-01',
              checkpointName: 'Clarity Visual Grade',
              checkType: 'VISUAL_GRADE',
              acceptableGrades: ['A', 'B']
            }
          ]
        }
      });
      expect(planRes.statusCode).toBe(201);
      const planId = planRes.json().data.id;
      expect(planRes.json().data.checkpoints.length).toBe(3);

      // 3. Create Inspection #1 (LOT-FAIL-01), record FAILED numeric measurement, and submit
      const insp1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/quality/inspections',
        headers: hInspector,
        payload: {
          companyId,
          planId,
          inspectionStage: 'INCOMING',
          sourceType: 'PURCHASE_RECEIPT',
          sourceReference: 'GRN-2026-101',
          productId,
          uomId,
          locationId,
          warehouseId,
          lotId: lotFailId,
          batchNumber: 'LOT-FAIL-01',
          inspectedQty: '20.0000'
        }
      });
      expect(insp1Res.statusCode).toBe(201);
      const insp1 = insp1Res.json().data;
      expect(insp1.sample_qty).toBe('5.0000'); // 25% of 20

      const recFailRes = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/inspections/${insp1.id}/results`,
        headers: hInspector,
        payload: {
          submitForApproval: true,
          results: [
            { checkpointCode: 'DIA-01', measuredValue: '20.8500', defectCount: 5 },
            { checkpointCode: 'CRK-01', measuredBoolean: true },
            { checkpointCode: 'CLR-01', measuredGrade: 'A' }
          ]
        }
      });
      expect(recFailRes.statusCode).toBe(200);
      expect(recFailRes.json().data.status).toBe('PENDING_APPROVAL');
      expect(recFailRes.json().data.evaluationSummary.overallPassed).toBe(false);

      // Viewer cannot approve disposition
      const viewerDisp = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/inspections/${insp1.id}/disposition`,
        headers: hViewer,
        payload: { disposition: 'QUARANTINE' }
      });
      expect(viewerDisp.statusCode).toBe(403);

      // Inspector self-approval blocked if unauthorized (403)
      const selfDisp = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/inspections/${insp1.id}/disposition`,
        headers: hInspector,
        payload: { disposition: 'QUARANTINE' }
      });
      expect(selfDisp.statusCode).toBe(403);

      // 4. Approver dispositions Inspection #1 as QUARANTINE with Hold + NCR
      const apprFailRes = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/inspections/${insp1.id}/disposition`,
        headers: hApprover,
        payload: {
          disposition: 'QUARANTINE',
          rejectionReason: 'Neck diameter out of spec (+0.65mm)',
          createHoldOnReject: true,
          createNcrOnReject: true,
          defectCategory: 'DIMENSIONAL',
          severity: 'CRITICAL',
          estimatedCostPkr: '3000.0000'
        }
      });
      expect(apprFailRes.statusCode).toBe(200);
      const failOutcome = apprFailRes.json().data;
      expect(failOutcome.inspection.status).toBe('FAILED');
      expect(failOutcome.inspection.lot_qc_status).toBe('QUARANTINED');
      expect(failOutcome.createdHold.status).toBe('ACTIVE');
      expect(failOutcome.createdHold.hold_type).toBe('QUARANTINE');
      expect(failOutcome.createdNcr.status).toBe('OPEN');
      const holdId = failOutcome.createdHold.id;
      const ncrId = failOutcome.createdNcr.id;

      // 5. CRITICAL EXIT CRITERIA CHECK:
      //    Quarantined / held batch LOT-FAIL-01 CANNOT be issued OR reserved!
      const blockedIssue = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/issue',
        headers: hOwner,
        payload: {
          sourceLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          lines: [
            {
              productId,
              uomId,
              quantity: '2.0000',
              batchNumber: 'LOT-FAIL-01'
            }
          ]
        }
      });
      expect(blockedIssue.statusCode).toBe(422);
      expect(blockedIssue.json().error.message).toMatch(/quality hold/i);

      const blockedReserve = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/reservations',
        headers: hOwner,
        payload: {
          locationId,
          productId,
          uomId,
          quantity: '2.0000',
          batchNumber: 'LOT-FAIL-01'
        }
      });
      expect(blockedReserve.statusCode).toBe(422);

      // Unheld healthy batch LOT-PASS-01 is still usable!
      const healthyReserve = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/reservations',
        headers: hOwner,
        payload: {
          locationId,
          productId,
          uomId,
          quantity: '2.0000',
          batchNumber: 'LOT-PASS-01'
        }
      });
      expect(healthyReserve.statusCode).toBe(201);

      // 6. Hold Override requires quality.hold.override; preserves evidence & unblocks stock
      const inspectorOverrideDenied = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/holds/${holdId}/resolve`,
        headers: hInspector,
        payload: { action: 'OVERRIDE', reason: 'Attempt without authority' }
      });
      expect(inspectorOverrideDenied.statusCode).toBe(403);

      const overrideRes = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/holds/${holdId}/resolve`,
        headers: hApprover,
        payload: {
          action: 'OVERRIDE',
          reason: 'Concession approved by Chief QA for non-critical cosmetic line'
        }
      });
      expect(overrideRes.statusCode).toBe(200);
      expect(overrideRes.json().data.status).toBe('OVERRIDDEN');
      expect(overrideRes.json().data.override_reason).toMatch(/Chief QA/);
      expect(overrideRes.json().data.lot_qc_status).toBe('RELEASED');

      // Now overridden batch LOT-FAIL-01 can be issued cleanly
      const unblockedIssue = await app.inject({
        method: 'POST',
        url: '/api/v1/inventory/transactions/issue',
        headers: hOwner,
        payload: {
          sourceLocationId: locationId,
          effectiveAt: new Date().toISOString(),
          lines: [
            {
              productId,
              uomId,
              quantity: '2.0000',
              batchNumber: 'LOT-FAIL-01'
            }
          ]
        }
      });
      expect(unblockedIssue.statusCode).toBe(201);

      // 7. NCR -> CAPA closure enforcement
      const prematureNcrClose = await app.inject({
        method: 'PATCH',
        url: `/api/v1/quality/ncr/${ncrId}`,
        headers: hInspector,
        payload: { status: 'CLOSED' }
      });
      expect(prematureNcrClose.statusCode).toBe(422);

      const capaRes = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/ncr/${ncrId}/capa`,
        headers: hInspector,
        payload: {
          actionType: 'CORRECTIVE',
          title: 'Enforce Supplier Mold Gauge Calibration',
          actionPlan: 'Require dimensional gauge certificate prior to vial dispatch',
          dueDate: '2027-02-01'
        }
      });
      expect(capaRes.statusCode).toBe(201);
      const capaId = capaRes.json().data.id;

      const verifyCapaRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/quality/capa/${capaId}`,
        headers: hApprover,
        payload: { status: 'VERIFIED', verificationNotes: 'Verified on next 3 lots' }
      });
      expect(verifyCapaRes.statusCode).toBe(200);
      expect(verifyCapaRes.json().data.status).toBe('VERIFIED');

      const closeNcrRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/quality/ncr/${ncrId}`,
        headers: hInspector,
        payload: { status: 'CLOSED', rootCause: 'Supplier mold wear on cavity #4' }
      });
      expect(closeNcrRes.statusCode).toBe(200);
      expect(closeNcrRes.json().data.status).toBe('CLOSED');

      // 8. Inspection #2 (LOT-PASS-01) -> PASS -> COA issued + CSV export + Overview + RLS
      const insp2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/quality/inspections',
        headers: hInspector,
        payload: {
          companyId,
          planId,
          inspectionStage: 'INCOMING',
          sourceType: 'PURCHASE_RECEIPT',
          sourceReference: 'GRN-2026-102',
          productId,
          uomId,
          locationId,
          warehouseId,
          lotId: lotPassId,
          batchNumber: 'LOT-PASS-01',
          inspectedQty: '20.0000'
        }
      });
      expect(insp2Res.statusCode).toBe(201);
      const insp2Id = insp2Res.json().data.id;

      await app.inject({
        method: 'POST',
        url: `/api/v1/quality/inspections/${insp2Id}/results`,
        headers: hInspector,
        payload: {
          submitForApproval: true,
          results: [
            { checkpointCode: 'DIA-01', measuredValue: '20.0200' },
            { checkpointCode: 'CRK-01', measuredBoolean: true },
            { checkpointCode: 'CLR-01', measuredGrade: 'A' }
          ]
        }
      });

      const passDispRes = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/inspections/${insp2Id}/disposition`,
        headers: hApprover,
        payload: { disposition: 'ACCEPT', dispositionNotes: 'Full batch conforms to spec' }
      });
      expect(passDispRes.statusCode).toBe(200);
      expect(passDispRes.json().data.inspection.status).toBe('PASSED');
      const coaNumber = passDispRes.json().data.inspection.certificate_number;
      expect(coaNumber).toMatch(/^COA-/);

      const coaRes = await app.inject({
        method: 'GET',
        url: `/api/v1/quality/inspections/${insp2Id}/certificate`,
        headers: hViewer
      });
      expect(coaRes.statusCode).toBe(200);
      expect(coaRes.json().data.certificateNumber).toBe(coaNumber);

      const csvRes = await app.inject({
        method: 'GET',
        url: '/api/v1/quality/inspections/export',
        headers: hViewer
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toMatch(/text\/csv/);
      expect(csvRes.body).toContain(coaNumber);

      const ovRes = await app.inject({
        method: 'GET',
        url: '/api/v1/quality/overview',
        headers: hViewer
      });
      expect(ovRes.statusCode).toBe(200);
      expect(ovRes.json().data.metrics.total_inspections_count).toBeGreaterThanOrEqual(2);

      // Tenant B isolation check (FORCE RLS)
      const tenantBIsolated = await app.inject({
        method: 'GET',
        url: `/api/v1/quality/inspections/${insp2Id}`,
        headers: hTenantB
      });
      expect(tenantBIsolated.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  }, 15000);
});
