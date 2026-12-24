/**
 * Phase 38 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 38), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 21),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 21 & Sec 52.5), docs/features/25-FEATURE-SPECIFICATION.md (Sec 40),
 * docs/13-DATA-MODEL.md (#71), docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md (#62, #63, #140), ADR-036.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { checkMigrations } = require('../../scripts/testing/check-migrations');
const { verifyPolicy } = require('../../scripts/testing/verify-policy');

const repoRoot = path.resolve(__dirname, '..', '..');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

function assert(condition, testName, details = '') {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  [PASS] ${testName}`);
  } else {
    failedTests++;
    console.error(`  [FAIL] ${testName}${details ? ': ' + details : ''}`);
  }
}

console.log('====================================================');
console.log('  RUNNING PHASE 38 PAYROLL MANAGEMENT GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-036-payroll-management.md',
  'database/migrations/0033_init_payroll_management.sql',
  'database/migrations/0033_init_payroll_management.down.sql',
  'shared/contracts/hrPayrollSetupSchemas.js',
  'shared/contracts/hrPayrollRunSchemas.js',
  'server/src/modules/hr-payroll/index.js',
  'server/src/modules/hr-payroll/domain/payrollCalculationEngine.js',
  'server/src/modules/hr-payroll/domain/payrollAccountingEngine.js',
  'server/src/modules/hr-payroll/domain/index.js',
  'server/src/modules/hr-payroll/infrastructure/repositories/payrollCommon.repository.js',
  'server/src/modules/hr-payroll/infrastructure/repositories/payrollSetup.repository.js',
  'server/src/modules/hr-payroll/infrastructure/repositories/payrollRun.repository.js',
  'server/src/modules/hr-payroll/infrastructure/repositories/index.js',
  'server/src/modules/hr-payroll/application/payrollSupport.js',
  'server/src/modules/hr-payroll/application/payrollPdf.js',
  'server/src/modules/hr-payroll/application/payrollSetup.service.js',
  'server/src/modules/hr-payroll/application/payrollRun.service.js',
  'server/src/modules/hr-payroll/application/hrPayroll.service.js',
  'server/src/modules/hr-payroll/api/hrPayrollRouteHelpers.js',
  'server/src/modules/hr-payroll/api/hrPayroll.routes.js',
  'client/src/services/hrPayrollService.js',
  'client/src/app/payroll/page.jsx',
  'client/src/app/payroll/PayrollSetupTab.jsx',
  'client/src/app/payroll/PayrollRunsPayslipsTab.jsx',
  'client/src/app/payroll/LoansAuditTab.jsx',
  'client/src/app/payroll/payroll.module.css',
  'tests/unit/server/hrPayrollEngine.test.js',
  'tests/integration/hr/payrollManagement.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 33,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql33 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0033_init_payroll_management.sql'),
  'utf8'
);
assert(
  (sql33.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 12,
  'Migration 0033 enforces FORCE ROW LEVEL SECURITY across all 12 Payroll tables'
);
assert(
  sql33.includes('enforce_hr_payroll_run_immutability') &&
    sql33.includes('enforce_hr_payroll_event_immutability'),
  'Migration 0033 enforces PostgreSQL immutability triggers on posted payroll runs and audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const payrollPerms = [
  'HR_PAYROLL_VIEW',
  'HR_PAYROLL_CONFIG_MANAGE',
  'HR_PAYROLL_CALCULATE',
  'HR_PAYROLL_APPROVE',
  'HR_PAYROLL_POST_PAY',
  'HR_PAYROLL_REVERSE',
  'HR_PAYROLL_EXPORT'
];
assert(
  payrollPerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 7 Phase 38 hr.payroll.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_PAYROLL_CALC_APPROVAL') &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_PAYROLL_CALC_POST'),
  'Maker-Checker Payroll SoD policies registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/hr-payroll/control-settings']) &&
    Boolean(spec.paths['/hr-payroll/components']) &&
    Boolean(spec.paths['/hr-payroll/structures']) &&
    Boolean(spec.paths['/hr-payroll/pay-periods']) &&
    Boolean(spec.paths['/hr-payroll/runs']) &&
    Boolean(spec.paths['/hr-payroll/runs/{id}/post']) &&
    Boolean(spec.paths['/hr-payroll/runs/{id}/pay']) &&
    Boolean(spec.paths['/hr-payroll/payslips/{id}/pdf']),
  'OpenAPI documents payroll controls, components, structures, periods, runs, GL posting, pay, and PDF payslips'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/hrPayrollEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 38 Vitest Payroll unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 38 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
