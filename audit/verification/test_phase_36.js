/**
 * Phase 36 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 36), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 19),
 * docs/modules/23-MODULES-SPECIFICATION.md (Modules 18 & 19), docs/features/25-FEATURE-SPECIFICATION.md (Sec 36 & 37),
 * docs/13-DATA-MODEL.md (#67 & #68), docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md (#62), ADR-034.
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
console.log('  RUNNING PHASE 36 HR & EMPLOYEE RECORDS GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-034-hr-and-employee-records.md',
  'database/migrations/0031_init_hr_and_employee_records.sql',
  'database/migrations/0031_init_hr_and_employee_records.down.sql',
  'shared/contracts/hrDirectorySchemas.js',
  'shared/contracts/hrLifecycleSchemas.js',
  'server/src/modules/hr/index.js',
  'server/src/modules/hr/domain/hrPrivacyEngine.js',
  'server/src/modules/hr/domain/hrLifecycleEngine.js',
  'server/src/modules/hr/domain/index.js',
  'server/src/modules/hr/infrastructure/repositories/hrCommon.repository.js',
  'server/src/modules/hr/infrastructure/repositories/hrDirectory.repository.js',
  'server/src/modules/hr/infrastructure/repositories/hrLifecycle.repository.js',
  'server/src/modules/hr/infrastructure/repositories/index.js',
  'server/src/modules/hr/application/hrSupport.js',
  'server/src/modules/hr/application/hrDirectory.service.js',
  'server/src/modules/hr/application/hrLifecycle.service.js',
  'server/src/modules/hr/application/hr.service.js',
  'server/src/modules/hr/api/hrRouteHelpers.js',
  'server/src/modules/hr/api/hr.routes.js',
  'client/src/services/hrService.js',
  'client/src/app/hr/page.jsx',
  'client/src/app/hr/DirectoryPositionsTab.jsx',
  'client/src/app/hr/ContractsCompensationTab.jsx',
  'client/src/app/hr/LifecycleAuditTab.jsx',
  'client/src/app/hr/hr.module.css',
  'tests/unit/server/hrEmployeeRecordsEngine.test.js',
  'tests/integration/hr/hrEmployeeRecords.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 31,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql31 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0031_init_hr_and_employee_records.sql'),
  'utf8'
);
assert(
  (sql31.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 11,
  'Migration 0031 enforces FORCE ROW LEVEL SECURITY across all 11 HR tables'
);
assert(
  sql31.includes('enforce_hr_lifecycle_immutability') &&
    sql31.includes('enforce_hr_event_immutability'),
  'Migration 0031 enforces PostgreSQL immutability triggers on applied lifecycle events and audit logs'
);

const shared = require(path.join(repoRoot, 'shared'));
const hrPerms = [
  'HR_EMPLOYEES_BASIC_VIEW',
  'HR_EMPLOYEES_PERSONAL_VIEW',
  'HR_EMPLOYEES_COMPENSATION_VIEW',
  'HR_EMPLOYEES_BANK_VIEW',
  'HR_EMPLOYEES_DOCUMENT_VIEW',
  'HR_EMPLOYEES_MANAGE',
  'HR_EMPLOYEES_LIFECYCLE_MANAGE',
  'HR_EMPLOYEES_LIFECYCLE_APPROVE',
  'HR_EMPLOYEES_EXPORT'
];
assert(
  hrPerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 9 Phase 36 hr.employees.* permissions exported cleanly'
);
assert(
  Boolean(shared.DEFAULT_SYSTEM_ROLES.HR_MANAGER) &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_HR_LIFECYCLE_APPROVAL'),
  'HR_MANAGER role and SOD_HR_LIFECYCLE_APPROVAL policy registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/hr/positions']) &&
    Boolean(spec.paths['/hr/skills']) &&
    Boolean(spec.paths['/hr/employees']) &&
    Boolean(spec.paths['/hr/employees/{id}/contracts']) &&
    Boolean(spec.paths['/hr/lifecycle-events/{id}/decide']) &&
    Boolean(spec.paths['/hr/reports/summary']) &&
    Boolean(spec.paths['/hr/reports/export']),
  'OpenAPI documents HR positions, skills, employees, contracts, lifecycle decisions, summary, and CSV export'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/hrEmployeeRecordsEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 36 Vitest HR unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 36 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
