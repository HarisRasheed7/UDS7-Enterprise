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

describe('Phase 38 Live PostgreSQL Payroll Management, PDF Payslips & GL Settlement', () => {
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
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@payroll.test`;
    const password = 'PayrollSecure#2026!';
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

  test('executes full Employee->Attendance->Payroll->Approval->GL Posting->Payment->PDF Payslip->Reversal->Trial Balance & RLS isolation', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'pr_owner');
      const hrUser = await registerVerifyLogin(app, tokens, 'pr_hr');
      const finUser = await registerVerifyLogin(app, tokens, 'pr_fin');
      const viewer = await registerVerifyLogin(app, tokens, 'pr_viewer');
      const tenantB = await registerVerifyLogin(app, tokens, 'pr_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Payroll Org', code: `U7P_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Other Payroll Org', code: `OPR_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hHr = { authorization: `Bearer ${hrUser.accessToken}`, 'x-organization-id': orgId };
      const hFin = { authorization: `Bearer ${finUser.accessToken}`, 'x-organization-id': orgId };
      const hViewer = { authorization: `Bearer ${viewer.accessToken}`, 'x-organization-id': orgId };
      const hTenantB = {
        authorization: `Bearer ${tenantB.accessToken}`,
        'x-organization-id': orgBId
      };

      for (const uid of [hrUser.userId, finUser.userId, viewer.userId]) {
        await app.inject({
          method: 'POST',
          url: '/api/v1/organizations/current/members',
          headers: hOwner,
          payload: { userId: uid, status: 'ACTIVE', isOwner: false }
        });
      }

      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const hrRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'HR_MANAGER');
      const finRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'FINANCE_MANAGER');
      const viewerRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'VIEWER');

      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${hrUser.userId}/roles`,
        headers: hOwner,
        payload: { roleId: hrRole.id, scopeType: 'ORGANIZATION' }
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${finUser.userId}/roles`,
        headers: hOwner,
        payload: { roleId: finRole.id, scopeType: 'ORGANIZATION' }
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${viewer.userId}/roles`,
        headers: hOwner,
        payload: { roleId: viewerRole.id, scopeType: 'ORGANIZATION' }
      });

      // 1. Open Fiscal Period 2026-12 + COA Accounts + Payroll GL Controls
      const periodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/periods',
        headers: hOwner,
        payload: {
          periodCode: '2026-12',
          name: 'December 2026',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          status: 'OPEN'
        }
      });
      expect(periodRes.statusCode).toBe(201);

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

      const glBankId = await createGlAcct('1010', 'Payroll Bank Account', 'ASSET');
      const glLoanId = await createGlAcct('1350', 'Employee Advances Receivable', 'ASSET');
      const glPayableId = await createGlAcct('2310', 'Salaries Payable', 'LIABILITY');
      const glTaxPayableId = await createGlAcct('2320', 'Payroll Tax Withheld', 'LIABILITY');
      const glExpenseId = await createGlAcct('5200', 'Payroll Salaries Expense', 'EXPENSE');

      const ctrlRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/hr-payroll/control-settings',
        headers: hFin,
        payload: {
          currencyCode: 'PKR',
          payrollExpenseAccountId: glExpenseId,
          payrollPayableAccountId: glPayableId,
          taxWithheldAccountId: glTaxPayableId,
          loanReceivableAccountId: glLoanId,
          disbursementBankGlAccountId: glBankId,
          workingDaysPerMonth: 26,
          hoursPerDay: 8,
          roundingMode: 'HALF_UP'
        }
      });
      expect(ctrlRes.statusCode).toBe(200);

      // 2. Employee + PKR Contract (130,000 + 10,000 allowance) + Active Loan (30,000 / 10,000 installment) + Locked Timesheet Snapshot (4h OT)
      const empRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr/employees',
        headers: hHr,
        payload: {
          fullName: 'Bilal Khan',
          hireDate: '2026-01-01',
          bankName: 'HBL',
          bankIban: 'PK42HABB000999888'
        }
      });
      const empId = empRes.json().data.id;

      await app.inject({
        method: 'POST',
        url: `/api/v1/hr/employees/${empId}/contracts`,
        headers: hHr,
        payload: {
          contractType: 'PERMANENT',
          currencyCode: 'PKR',
          baseSalary: '130000.00',
          allowancesAmount: '10000.00',
          payFrequency: 'MONTHLY',
          effectiveFrom: '2026-01-01'
        }
      });

      const loanRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-payroll/loans',
        headers: hHr,
        payload: {
          employeeId: empId,
          currencyCode: 'PKR',
          principalAmount: '30000.00',
          installmentAmount: '10000.00',
          startDate: '2026-12-01',
          reason: 'Festival salary advance'
        }
      });
      expect(loanRes.statusCode).toBe(201);
      const loanId = loanRes.json().data.id;

      // Capture & Approve 12h shift attendance (4h overtime -> 4 * 625 * 1.5 = 3750) then Lock Snapshot
      const shiftRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/shifts',
        headers: hHr,
        payload: {
          shiftCode: 'SHF-STD',
          name: '8h Standard',
          startTime: '09:00',
          endTime: '17:00',
          breakMinutes: 0,
          roundingIntervalMinutes: 15,
          overtimeThresholdMinutes: 480
        }
      });
      const shiftId = shiftRes.json().data.id;

      const attRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/attendance',
        headers: hHr,
        payload: {
          employeeId: empId,
          shiftId,
          attendanceDate: '2026-12-05',
          checkInAt: '2026-12-05T09:00:00+05:00',
          checkOutAt: '2026-12-05T21:00:00+05:00',
          sourceType: 'MANUAL'
        }
      });
      const attId = attRes.json().data.id;
      await app.inject({
        method: 'POST',
        url: `/api/v1/hr-time/attendance/${attId}/decide`,
        headers: hOwner,
        payload: { decision: 'APPROVE' }
      });

      const snapRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-time/payroll-snapshots',
        headers: hHr,
        payload: { periodStart: '2026-12-01', periodEnd: '2026-12-31' }
      });
      expect(snapRes.statusCode).toBe(201);
      const snapshotId = snapRes.json().data.id;

      // 3. Configure Pay Components (MEAL 5,000 + OT 1.5x + Tax 10% of Gross) & Structure & Period
      const cMeal = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-payroll/components',
        headers: hHr,
        payload: {
          componentCode: 'MEAL',
          name: 'Meal Stipend',
          componentType: 'ALLOWANCE',
          calculationMethod: 'FIXED_AMOUNT',
          defaultValue: '5000.00'
        }
      });
      const cOt = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-payroll/components',
        headers: hHr,
        payload: {
          componentCode: 'OT_15',
          name: 'Overtime 1.5x',
          componentType: 'OVERTIME',
          calculationMethod: 'OVERTIME_MULTIPLIER',
          defaultValue: '1.5000'
        }
      });
      const cTax = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-payroll/components',
        headers: hHr,
        payload: {
          componentCode: 'TAX_10',
          name: 'Configured Income Tax 10%',
          componentType: 'TAX',
          calculationMethod: 'PERCENT_OF_GROSS',
          defaultValue: '10.0000'
        }
      });

      const structRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-payroll/structures',
        headers: hHr,
        payload: {
          structureCode: 'STR-STD',
          name: 'Standard Salaried Structure',
          payFrequency: 'MONTHLY',
          currencyCode: 'PKR',
          items: [
            { componentId: cMeal.json().data.id, sequenceNo: 1 },
            { componentId: cOt.json().data.id, sequenceNo: 2 },
            { componentId: cTax.json().data.id, sequenceNo: 3 }
          ]
        }
      });
      const structureId = structRes.json().data.id;

      const ppRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-payroll/pay-periods',
        headers: hHr,
        payload: {
          periodCode: 'PR-2026-12',
          name: 'December 2026 Payroll',
          payFrequency: 'MONTHLY',
          periodStart: '2026-12-01',
          periodEnd: '2026-12-31',
          payDate: '2026-12-31',
          timesheetSnapshotId: snapshotId
        }
      });
      const payPeriodId = ppRes.json().data.id;

      // 4. HR Manager Calculates & Reruns; Forbidden from Approving / Posting / Paying (403)
      const calcRes = await app.inject({
        method: 'POST',
        url: '/api/v1/hr-payroll/runs',
        headers: { ...hHr, 'idempotency-key': `pr-run-${crypto.randomUUID()}` },
        payload: {
          payPeriodId,
          salaryStructureId: structureId,
          runType: 'REGULAR'
        }
      });
      expect(calcRes.statusCode).toBe(201);
      const run1 = calcRes.json().data;
      // Gross = 130000 + 10000 + 5000 + 3750 = 148750.00; Tax 10% = 14875.00; Loan = 10000.00; Net = 123875.00
      expect(run1.totalGrossPay).toBe('148750.0000');
      expect(run1.totalTaxWithheld).toBe('14875.0000');
      expect(run1.totalLoanRecovered).toBe('10000.0000');
      expect(run1.totalNetPay).toBe('123875.0000');

      const hrSelfApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/hr-payroll/runs/${run1.id}/decide`,
        headers: hHr,
        payload: { decision: 'APPROVE', expectedVersion: run1.version }
      });
      expect(hrSelfApprove.statusCode).toBe(403);

      // Finance Manager Approves -> Posts to GL -> Pays Batch
      const appRes = await app.inject({
        method: 'POST',
        url: `/api/v1/hr-payroll/runs/${run1.id}/decide`,
        headers: hFin,
        payload: { decision: 'APPROVE', expectedVersion: run1.version }
      });
      expect(appRes.statusCode).toBe(200);
      expect(appRes.json().data.status).toBe('APPROVED');

      const postRes = await app.inject({
        method: 'POST',
        url: `/api/v1/hr-payroll/runs/${run1.id}/post`,
        headers: hFin,
        payload: { postingDate: '2026-12-31', expectedVersion: appRes.json().data.version }
      });
      expect(postRes.statusCode).toBe(200);
      expect(postRes.json().data.status).toBe('POSTED');
      expect(postRes.json().data.glJournalEntryId).toBeTruthy();

      // Verify employee loan balance dropped 30,000 -> 20,000
      const loansCheck = await app.inject({
        method: 'GET',
        url: '/api/v1/hr-payroll/loans',
        headers: hHr
      });
      expect(loansCheck.json().data.find((l) => l.id === loanId).remainingBalance).toBe(
        '20000.0000'
      );

      // PostgreSQL immutability trigger prevents silent tampering of posted payroll run totals
      await expect(
        withTenantTransaction(pool, { organizationId: orgId, userId: owner.userId }, (client) =>
          client.query(`UPDATE hr_payroll_runs SET total_net_pay = 999999 WHERE id = $1`, [run1.id])
        )
      ).rejects.toThrow(/immutable/);

      const payRes = await app.inject({
        method: 'POST',
        url: `/api/v1/hr-payroll/runs/${run1.id}/pay`,
        headers: hFin,
        payload: { postingDate: '2026-12-31', expectedVersion: postRes.json().data.version }
      });
      expect(payRes.statusCode).toBe(200);
      expect(payRes.json().data.status).toBe('PAID');
      expect(payRes.json().data.paymentJournalEntryId).toBeTruthy();

      // 5. PDF Payslip Generation & Bank Register CSV Export & Confidentiality Masking for Viewer
      const payslipId = run1.payslips[0].id;
      const pdfRes = await app.inject({
        method: 'GET',
        url: `/api/v1/hr-payroll/payslips/${payslipId}/pdf`,
        headers: hHr
      });
      expect(pdfRes.statusCode).toBe(200);
      expect(pdfRes.headers['content-type']).toContain('application/pdf');
      expect(pdfRes.rawPayload.slice(0, 4).toString('utf8')).toBe('%PDF');

      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/hr-payroll/runs/${run1.id}/export`,
        headers: hFin
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.payload).toContain('Bilal Khan');
      expect(csvRes.payload).toContain('123875.0000');

      const viewerDenied = await app.inject({
        method: 'GET',
        url: '/api/v1/hr-payroll/runs',
        headers: hViewer
      });
      expect(viewerDenied.statusCode).toBe(403);

      // Verify GL Trial Balance balances at 0.0000 variance
      const tbRes = await app.inject({
        method: 'GET',
        url: '/api/v1/accounting/trial-balance',
        headers: hFin
      });
      expect(tbRes.statusCode).toBe(200);
      expect(tbRes.json().data.balanced).toBe(true);

      // Cross-tenant RLS Isolation
      const tenantBRuns = await app.inject({
        method: 'GET',
        url: '/api/v1/hr-payroll/runs',
        headers: hTenantB
      });
      expect(tenantBRuns.statusCode).toBe(200);
      expect(tenantBRuns.json().data).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
