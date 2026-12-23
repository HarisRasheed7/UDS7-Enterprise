/**
 * Phase 37 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 37), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 20),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 20), docs/features/25-FEATURE-SPECIFICATION.md (Sec 38 & 39),
 * docs/13-DATA-MODEL.md (#69 & #70), ADR-035.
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
console.log('  RUNNING PHASE 37 ATTENDANCE, LEAVE & SCHEDULING');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-035-attendance-leave-and-scheduling.md',
  'database/migrations/0032_init_attendance_leave_scheduling.sql',
  'database/migrations/0032_init_attendance_leave_scheduling.down.sql',
  'shared/contracts/hrAttendanceSchemas.js',
  'shared/contracts/hrLeaveSchemas.js',
  'server/src/modules/hr-time/index.js',
  'server/src/modules/hr-time/domain/timeCalculationEngine.js',
  'server/src/modules/hr-time/domain/leaveGovernanceEngine.js',
  'server/src/modules/hr-time/domain/index.js',
  'server/src/modules/hr-time/infrastructure/repositories/timeCommon.repository.js',
  'server/src/modules/hr-time/infrastructure/repositories/attendance.repository.js',
  'server/src/modules/hr-time/infrastructure/repositories/leaveSnapshot.repository.js',
  'server/src/modules/hr-time/infrastructure/repositories/index.js',
  'server/src/modules/hr-time/application/timeSupport.js',
  'server/src/modules/hr-time/application/attendance.service.js',
  'server/src/modules/hr-time/application/leaveSnapshot.service.js',
  'server/src/modules/hr-time/application/hrTime.service.js',
  'server/src/modules/hr-time/api/hrTimeRouteHelpers.js',
  'server/src/modules/hr-time/api/hrTime.routes.js',
  'client/src/services/hrTimeService.js',
  'client/src/app/attendance/page.jsx',
  'client/src/app/attendance/ShiftsAttendanceTab.jsx',
  'client/src/app/attendance/LeaveManagementTab.jsx',
  'client/src/app/attendance/PayrollSnapshotsTab.jsx',
  'client/src/app/attendance/attendance.module.css',
  'tests/unit/server/hrAttendanceLeaveEngine.test.js',
  'tests/integration/hr/attendanceLeaveScheduling.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 32,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql32 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0032_init_attendance_leave_scheduling.sql'),
  'utf8'
);
assert(
  (sql32.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 12,
  'Migration 0032 enforces FORCE ROW LEVEL SECURITY across all 12 Attendance/Leave tables'
);
assert(
  sql32.includes('enforce_hr_attendance_immutability') &&
    sql32.includes('enforce_hr_time_event_immutability'),
  'Migration 0032 enforces PostgreSQL immutability triggers on locked attendance logs and audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const timePerms = [
  'HR_ATTENDANCE_VIEW',
  'HR_ATTENDANCE_MANAGE',
  'HR_ATTENDANCE_APPROVE',
  'HR_LEAVE_MANAGE',
  'HR_LEAVE_APPROVE',
  'HR_PAYROLL_SNAPSHOT_LOCK',
  'HR_ATTENDANCE_EXPORT'
];
assert(
  timePerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 7 Phase 37 Attendance/Leave permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_HR_ATTENDANCE_APPROVAL') &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_HR_LEAVE_APPROVAL'),
  'Maker-Checker Attendance and Leave SoD policies registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/hr-time/shifts']) &&
    Boolean(spec.paths['/hr-time/attendance']) &&
    Boolean(spec.paths['/hr-time/attendance/import']) &&
    Boolean(spec.paths['/hr-time/leave-types']) &&
    Boolean(spec.paths['/hr-time/leave-requests']) &&
    Boolean(spec.paths['/hr-time/payroll-snapshots']) &&
    Boolean(spec.paths['/hr-time/reports/export']),
  'OpenAPI documents shifts, attendance capture/import, leave requests, payroll snapshots, and CSV export'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/hrAttendanceLeaveEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 37 Vitest Attendance & Leave unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 37 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
