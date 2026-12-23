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

describe('Phase 37 Live PostgreSQL Attendance, Leave & Scheduling', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@time.test`;
    const password = 'TimeSecure#2026!';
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

  test('executes overnight shifts, duplicate-safe imports, SoD attendance & leave approvals, overlapping leave blocks, locked payroll snapshots, late edit blocks, CSV export, and RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'tm_owner');
      const maker = await registerVerifyLogin(app, tokens, 'tm_maker');
      const checker = await registerVerifyLogin(app, tokens, 'tm_checker');
      const viewer = await registerVerifyLogin(app, tokens, 'tm_viewer');
      const tenantB = await registerVerifyLogin(app, tokens, 'tm_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Time Org', code: `U7M_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other Time Org', code: `OTM_${crypto.randomUUID().slice(0, 6)}` }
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
      const hrRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'HR_MANAGER');
      const viewerRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'VIEWER');

      for (const uid of [maker.userId, checker.userId]) {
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

      // 1. Onboard employee & configure Overnight Shift + Schedule + Holiday
      const empRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr/employees',
        headers: hMaker,
        payload: {
          fullName: 'Usman Tariq',
          hireDate: '2026-01-05',
          employmentType: 'FULL_TIME'
        }
      });
      expect(empRes.statusCode).toBe(201);
      const empId = empRes.json().data.id;

      const shiftRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/shifts',
        headers: hMaker,
        payload: {
          shiftCode: 'SHF-NIGHT',
          name: 'Night Operations Shift',
          timezone: 'Asia/Karachi',
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
          breakMinutes: 30,
          graceLateMinutes: 15,
          roundingIntervalMinutes: 15,
          overtimeThresholdMinutes: 480
        }
      });
      expect(shiftRes.statusCode).toBe(201);
      const shiftId = shiftRes.json().data.id;

      const schedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/schedules',
        headers: hMaker,
        payload: {
          employeeId: empId,
          shiftId,
          effectiveFrom: '2026-01-01',
          workDays: [1, 2, 3, 4, 5]
        }
      });
      expect(schedRes.statusCode).toBe(201);

      const holRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/holidays',
        headers: hMaker,
        payload: { holidayDate: '2026-12-25', name: 'Quaid-e-Azam Day', holidayType: 'PUBLIC' }
      });
      expect(holRes.statusCode).toBe(201);

      // 2. Duplicate-safe bulk attendance import (overnight clock 22:00 -> 07:00+1 = 480 reg + 30 OT)
      const extId = `CLK-${crypto.randomUUID().slice(0, 8)}`;
      const imp1 = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/attendance/import',
        headers: hMaker,
        payload: {
          records: [
            {
              employeeId: empId,
              attendanceDate: '2026-12-01',
              checkInAt: '2026-12-01T22:00:00+05:00',
              checkOutAt: '2026-12-02T07:00:00+05:00',
              sourceType: 'IMPORT',
              externalEventId: extId,
              submitForApproval: true
            }
          ]
        }
      });
      expect(imp1.statusCode).toBe(201);
      expect(imp1.json().data.insertedCount).toBe(1);
      const attLog = imp1.json().data.records[0];
      expect(attLog.regularMinutes).toBe(480);
      expect(attLog.overtimeMinutes).toBe(30);

      // Re-importing same externalEventId deduplicates silently cleanly
      const impDup = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/attendance/import',
        headers: hMaker,
        payload: {
          records: [
            {
              employeeId: empId,
              attendanceDate: '2026-12-01',
              checkInAt: '2026-12-01T22:00:00+05:00',
              checkOutAt: '2026-12-02T07:00:00+05:00',
              sourceType: 'IMPORT',
              externalEventId: extId,
              submitForApproval: true
            }
          ]
        }
      });
      expect(impDup.statusCode).toBe(201);
      expect(impDup.json().data.insertedCount).toBe(0);
      expect(impDup.json().data.duplicatesSkipped).toBe(1);

      // Maker cannot self-approve attendance (SOD_HR_ATTENDANCE_APPROVAL); Checker approves
      const selfAtt = await app.inject({
        method: 'POST',
        url: `/api/v1/hr-time/attendance/${attLog.id}/decide`,
        headers: hMaker,
        payload: { decision: 'APPROVE', expectedVersion: attLog.version }
      });
      expect(selfAtt.statusCode).toBe(403);

      const okAtt = await app.inject({
        method: 'POST',
        url: `/api/v1/hr-time/attendance/${attLog.id}/decide`,
        headers: hChecker,
        payload: { decision: 'APPROVE', expectedVersion: attLog.version }
      });
      expect(okAtt.statusCode).toBe(200);
      expect(okAtt.json().data.status).toBe('APPROVED');

      // 3. Leave type + balance + overlap block + Maker-Checker leave approval
      const ltRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/leave-types',
        headers: hMaker,
        payload: {
          leaveCode: 'ANNUAL',
          name: 'Annual Paid Leave',
          isPaid: true,
          accrualDaysPerYear: '20'
        }
      });
      expect(ltRes.statusCode).toBe(201);
      const leaveTypeId = ltRes.json().data.id;

      const balRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/leave-balances',
        headers: hMaker,
        payload: {
          employeeId: empId,
          leaveTypeId,
          leaveYear: 2026,
          allocatedDays: '10.0000'
        }
      });
      expect(balRes.statusCode).toBe(201);

      const lr1 = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/leave-requests',
        headers: hMaker,
        payload: {
          employeeId: empId,
          leaveTypeId,
          startDate: '2026-12-10',
          endDate: '2026-12-12',
          reason: 'Family travel',
          submitImmediately: true
        }
      });
      expect(lr1.statusCode).toBe(201);
      const leaveReq = lr1.json().data;
      expect(leaveReq.totalDays).toBe('3.0000');

      // Overlapping leave request 2026-12-11..2026-12-13 MUST be rejected (422)
      const lrOverlap = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/leave-requests',
        headers: hMaker,
        payload: {
          employeeId: empId,
          leaveTypeId,
          startDate: '2026-12-11',
          endDate: '2026-12-13',
          reason: 'Overlapping attempt'
        }
      });
      expect(lrOverlap.statusCode).toBe(422);

      const selfLeave = await app.inject({
        method: 'POST',
        url: `/api/v1/hr-time/leave-requests/${leaveReq.id}/decide`,
        headers: hMaker,
        payload: { decision: 'APPROVE', expectedVersion: leaveReq.version }
      });
      expect(selfLeave.statusCode).toBe(403);

      const okLeave = await app.inject({
        method: 'POST',
        url: `/api/v1/hr-time/leave-requests/${leaveReq.id}/decide`,
        headers: hChecker,
        payload: { decision: 'APPROVE', expectedVersion: leaveReq.version }
      });
      expect(okLeave.statusCode).toBe(200);
      expect(okLeave.json().data.status).toBe('APPROVED');

      // 4. Lock Payroll Snapshot for Dec 2026 & prove late corrections + DB tampering are blocked
      const snapRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/payroll-snapshots',
        headers: hChecker,
        payload: {
          periodStart: '2026-12-01',
          periodEnd: '2026-12-31',
          notes: 'Dec 2026 Payroll Freeze'
        }
      });
      expect(snapRes.statusCode).toBe(201);
      const snap = snapRes.json().data;
      expect(snap.totalRegularHours).toBe('8.0000');
      expect(snap.totalOvertimeHours).toBe('0.5000');
      expect(snap.totalPaidLeaveDays).toBe('3.0000');
      expect(snap.lockedAttendanceCount).toBe(1);

      const lateEdit = await app.inject({
        method: 'PATCH',
        url: `/api/v1/hr-time/attendance/${attLog.id}/correct`,
        headers: hMaker,
        payload: {
          checkInAt: '2026-12-01T22:00:00+05:00',
          checkOutAt: '2026-12-02T09:00:00+05:00',
          correctionReason: 'Late post-lock tweak'
        }
      });
      expect(lateEdit.statusCode).toBe(422);

      await expect(
        withTenantTransaction(pool, { organizationId: orgId, userId: owner.userId }, (client) =>
          client.query(`UPDATE hr_attendance_logs SET overtime_minutes = 999 WHERE id = $1`, [
            attLog.id
          ])
        )
      ).rejects.toThrow(/LOCKED|consumed by payroll/i);

      // 5. Audited CSV export + RLS Isolation
      const csvDenied = await app.inject({
        method: 'GET',
        url: '/api/v1/hr-time/reports/export',
        headers: hViewer
      });
      expect(csvDenied.statusCode).toBe(403);

      const csvOk = await app.inject({
        method: 'GET',
        url: '/api/v1/hr-time/reports/export',
        headers: hChecker
      });
      expect(csvOk.statusCode).toBe(200);
      expect(csvOk.headers['content-type']).toContain('text/csv');
      expect(csvOk.payload).toContain('Usman Tariq');

      const tenantBList = await app.inject({
        method: 'GET',
        url: '/api/v1/hr-time/attendance',
        headers: hTenantB
      });
      expect(tenantBList.statusCode).toBe(200);
      expect(tenantBList.json().data).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
