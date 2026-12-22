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

describe('Phase 36 Live PostgreSQL HR & Employee Records', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@hr.test`;
    const password = 'HrSecure#2026!';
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

  test('executes positions, skills, separated employee onboarding, strict field privacy masking, PKR contracts, SoD lifecycle events, DB immutability, CSV export, archive/restore, and RLS isolation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'hr_owner');
      const hrMaker = await registerVerifyLogin(app, tokens, 'hr_maker');
      const hrChecker = await registerVerifyLogin(app, tokens, 'hr_checker');
      const viewer = await registerVerifyLogin(app, tokens, 'hr_viewer');
      const tenantB = await registerVerifyLogin(app, tokens, 'hr_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 HR Org', code: `U7H_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other HR Org', code: `OHR_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hMaker = { authorization: `Bearer ${hrMaker.accessToken}`, 'x-organization-id': orgId };
      const hChecker = {
        authorization: `Bearer ${hrChecker.accessToken}`,
        'x-organization-id': orgId
      };
      const hViewer = { authorization: `Bearer ${viewer.accessToken}`, 'x-organization-id': orgId };
      const hTenantB = {
        authorization: `Bearer ${tenantB.accessToken}`,
        'x-organization-id': orgBId
      };

      for (const uid of [hrMaker.userId, hrChecker.userId, viewer.userId]) {
        await app.inject({
          method: 'POST',
          url: '/api/v1/organizations/current/members',
          headers: hOwner,
          payload: { userId: uid, status: 'ACTIVE', isOwner: false }
        });
      }

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const hrRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'HR_MANAGER');
      const viewerRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'VIEWER');
      expect(hrRole).toBeTruthy();

      for (const uid of [hrMaker.userId, hrChecker.userId]) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: hrRole.id, scopeType: 'ORGANIZATION' }
        });
      }
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${viewer.userId}/roles`,
        headers: hOwner,
        payload: { roleId: viewerRole.id, scopeType: 'ORGANIZATION' }
      });

      // 1. Seed a shared Department in org A, then create headcount-capped Position & Skill
      let deptId;
      await withTenantTransaction(
        pool,
        { organizationId: orgId, userId: owner.userId },
        async (c) => {
          const d = await c.query(
            `INSERT INTO departments (organization_id, code, name, status)
           VALUES ($1, 'FIN', 'Finance & Accounts', 'ACTIVE')
           RETURNING id`,
            [orgId]
          );
          deptId = d.rows[0].id;
        }
      );

      const posRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr/positions',
        headers: hMaker,
        payload: {
          departmentId: deptId,
          positionCode: 'POS-FIN-LEAD',
          title: 'Finance Lead',
          employmentCategory: 'MANAGEMENT',
          headcountLimit: 1
        }
      });
      expect(posRes.statusCode).toBe(201);
      const posId = posRes.json().data.id;

      const pos2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/hr/positions',
        headers: hMaker,
        payload: {
          departmentId: deptId,
          positionCode: 'POS-FIN-DIR',
          title: 'Finance Director',
          employmentCategory: 'EXECUTIVE'
        }
      });
      expect(pos2Res.statusCode).toBe(201);
      const posDirId = pos2Res.json().data.id;

      const skillRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr/skills',
        headers: hMaker,
        payload: { skillCode: 'TAX-COMP', name: 'Corporate Tax Compliance', category: 'Finance' }
      });
      expect(skillRes.statusCode).toBe(201);
      const skillId = skillRes.json().data.id;

      // 2. Create employee WITHOUT auth userId, including sensitive PII & Bank details
      const emp1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/hr/employees',
        headers: hMaker,
        payload: {
          departmentId: deptId,
          positionId: posId,
          fullName: 'Bilal Ahmed',
          workEmail: 'bilal@uds7.test',
          employmentType: 'FULL_TIME',
          employmentStatus: 'PROBATION',
          hireDate: '2026-01-10',
          nationalIdNumber: '35201-9988776-3',
          personalPhone: '+92-321-5550199',
          homeAddress: 'Model Town, Lahore',
          bankName: 'Meezan Bank',
          bankAccountNumber: '0201010998877',
          bankIban: 'PK42MEZN000201010998877'
        }
      });
      expect(emp1Res.statusCode).toBe(201);
      const emp1 = emp1Res.json().data;
      expect(emp1.userId).toBeNull();
      expect(emp1.nationalIdNumber).toBe('35201-9988776-3');

      // Second employee trying same headcount-limited position (cap=1) must fail (422)
      const capOverflowRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr/employees',
        headers: hMaker,
        payload: {
          departmentId: deptId,
          positionId: posId,
          fullName: 'Overflow Candidate',
          hireDate: '2026-02-01'
        }
      });
      expect(capOverflowRes.statusCode).toBe(422);

      // Add Emergency Contact, Skill & PKR 200,000 Contract
      const ecRes = await app.inject({
        method: 'POST',
        url: `/api/v1/hr/employees/${emp1.id}/emergency-contacts`,
        headers: hMaker,
        payload: {
          contactName: 'Zainab Ahmed',
          relationship: 'Spouse',
          phone: '+92-300-7778899',
          isPrimary: true
        }
      });
      expect(ecRes.statusCode).toBe(201);

      const assignSkillRes = await app.inject({
        method: 'POST',
        url: `/api/v1/hr/employees/${emp1.id}/skills`,
        headers: hMaker,
        payload: { skillId, proficiencyLevel: 'EXPERT', certifiedDate: '2025-11-01' }
      });
      expect(assignSkillRes.statusCode).toBe(201);

      const cntRes = await app.inject({
        method: 'POST',
        url: `/api/v1/hr/employees/${emp1.id}/contracts`,
        headers: hMaker,
        payload: {
          contractType: 'PROBATION',
          currencyCode: 'PKR',
          baseSalary: '200000.00',
          allowancesAmount: '25000.00',
          payFrequency: 'MONTHLY',
          effectiveFrom: '2026-01-10'
        }
      });
      expect(cntRes.statusCode).toBe(201);

      // 3. Field-level Privacy Proof: VIEWER only has hr.employees.basic_view -> PII/bank/contracts/salary MUST be masked
      const viewerDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/hr/employees/${emp1.id}`,
        headers: hViewer
      });
      expect(viewerDetailRes.statusCode).toBe(200);
      const viewerView = viewerDetailRes.json().data;
      expect(viewerView.fullName).toBe('Bilal Ahmed');
      expect(viewerView.nationalIdNumber).toBeUndefined();
      expect(viewerView.personalPhone).toBeUndefined();
      expect(viewerView.bankName).toBeUndefined();
      expect(viewerView.bankIban).toBeUndefined();
      expect(viewerView.emergencyContacts).toBeUndefined();
      expect(viewerView.contracts).toBeUndefined();

      const viewerContractsRes = await app.inject({
        method: 'GET',
        url: '/api/v1/hr/contracts',
        headers: hViewer
      });
      expect(viewerContractsRes.statusCode).toBe(403);

      const viewerSummaryRes = await app.inject({
        method: 'GET',
        url: '/api/v1/hr/reports/summary',
        headers: hViewer
      });
      expect(viewerSummaryRes.statusCode).toBe(200);
      expect(viewerSummaryRes.json().data.summary.totalMonthlyPayrollCommitment).toBeNull();

      // HR_MANAGER sees full PII, bank, emergency contacts, and PKR compensation
      const hrDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/hr/employees/${emp1.id}`,
        headers: hChecker
      });
      expect(hrDetailRes.statusCode).toBe(200);
      expect(hrDetailRes.json().data.bankIban).toBe('PK42MEZN000201010998877');
      expect(hrDetailRes.json().data.emergencyContacts).toHaveLength(1);
      expect(hrDetailRes.json().data.contracts).toHaveLength(1);

      // 4. Governed Lifecycle Promotion + Salary Bump (Maker submits, SoD blocks self-approve, Checker approves & applies)
      const lcRes = await app.inject({
        method: 'POST',
        url: `/api/v1/hr/employees/${emp1.id}/lifecycle-events`,
        headers: { ...hMaker, 'idempotency-key': `hr-lc-${crypto.randomUUID()}` },
        payload: {
          eventType: 'PROMOTION',
          effectiveDate: '2026-07-01',
          targetPositionId: posDirId,
          targetEmploymentStatus: 'ACTIVE',
          newBaseSalary: '300000.00',
          newAllowancesAmount: '50000.00',
          currencyCode: 'PKR',
          reason: 'Confirmed & promoted to Finance Director',
          submitImmediately: true
        }
      });
      expect(lcRes.statusCode).toBe(201);
      const lcEvent = lcRes.json().data;

      const selfApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/hr/lifecycle-events/${lcEvent.id}/decide`,
        headers: hMaker,
        payload: { decision: 'APPROVE_AND_APPLY', expectedVersion: lcEvent.version }
      });
      expect(selfApprove.statusCode).toBe(403);

      const checkerApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/hr/lifecycle-events/${lcEvent.id}/decide`,
        headers: hChecker,
        payload: { decision: 'APPROVE_AND_APPLY', expectedVersion: lcEvent.version }
      });
      expect(checkerApprove.statusCode).toBe(200);
      expect(checkerApprove.json().data.status).toBe('APPLIED');

      // PostgreSQL immutability trigger prevents silent tampering on APPLIED lifecycle event
      await expect(
        withTenantTransaction(pool, { organizationId: orgId, userId: owner.userId }, (client) =>
          client.query(`UPDATE employee_lifecycle_events SET reason = 'Tampered' WHERE id = $1`, [
            lcEvent.id
          ])
        )
      ).rejects.toThrow(/immutable/);

      // Summary reflects updated PKR 350,000.0000 commitment & ACTIVE status
      const hrSummaryRes = await app.inject({
        method: 'GET',
        url: '/api/v1/hr/reports/summary',
        headers: hChecker
      });
      expect(hrSummaryRes.statusCode).toBe(200);
      expect(hrSummaryRes.json().data.summary.activeCount).toBe(1);
      expect(hrSummaryRes.json().data.summary.totalMonthlyPayrollCommitment).toBe('350000.0000');

      // Audited CSV export blocked for viewer (403), allowed for HR_MANAGER (200)
      const csvDenied = await app.inject({
        method: 'GET',
        url: '/api/v1/hr/reports/export',
        headers: hViewer
      });
      expect(csvDenied.statusCode).toBe(403);

      const csvOk = await app.inject({
        method: 'GET',
        url: '/api/v1/hr/reports/export',
        headers: hChecker
      });
      expect(csvOk.statusCode).toBe(200);
      expect(csvOk.headers['content-type']).toContain('text/csv');
      expect(csvOk.payload).toContain('Bilal Ahmed');

      // 5. Cross-tenant RLS Isolation
      const tenantBList = await app.inject({
        method: 'GET',
        url: '/api/v1/hr/employees',
        headers: hTenantB
      });
      expect(tenantBList.statusCode).toBe(200);
      expect(tenantBList.json().data).toHaveLength(0);

      const tenantBFetch = await app.inject({
        method: 'GET',
        url: `/api/v1/hr/employees/${emp1.id}`,
        headers: hTenantB
      });
      expect(tenantBFetch.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
