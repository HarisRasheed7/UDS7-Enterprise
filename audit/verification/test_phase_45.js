/**
 * Phase 45 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 45), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 27),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 28), docs/features/25-FEATURE-SPECIFICATION.md (Sec 47), ADR-043.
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
console.log('  RUNNING PHASE 45 FLEET MANAGEMENT GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-043-fleet-management.md',
  'database/migrations/0040_init_fleet_management.sql',
  'database/migrations/0040_init_fleet_management.down.sql',
  'shared/contracts/fleetSchemas.js',
  'server/src/modules/fleet/index.js',
  'server/src/modules/fleet/domain/fleetOperationsEngine.js',
  'server/src/modules/fleet/domain/index.js',
  'server/src/modules/fleet/infrastructure/repositories/fleetCommon.repository.js',
  'server/src/modules/fleet/infrastructure/repositories/fleetCore.repository.js',
  'server/src/modules/fleet/infrastructure/repositories/index.js',
  'server/src/modules/fleet/application/fleetSupport.js',
  'server/src/modules/fleet/application/fleet.service.js',
  'server/src/modules/fleet/api/fleetRouteHelpers.js',
  'server/src/modules/fleet/api/fleet.routes.js',
  'client/src/services/fleetService.js',
  'client/src/app/fleet/page.jsx',
  'client/src/app/fleet/VehiclesComplianceTab.jsx',
  'client/src/app/fleet/DriversTripsTab.jsx',
  'client/src/app/fleet/FuelMaintenanceCostsTab.jsx',
  'client/src/app/fleet/fleet.module.css',
  'tests/unit/server/fleetOperationsEngine.test.js',
  'tests/integration/sales/fleetOperationsCompliance.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 40,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql40 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0040_init_fleet_management.sql'),
  'utf8'
);
assert(
  (sql40.match(/ALTER TABLE \w+ FORCE ROW LEVEL SECURITY/g) || []).length === 12,
  'Migration 0040 enforces FORCE ROW LEVEL SECURITY across all 12 fleet tables'
);
assert(
  (sql40.match(/'fleet\./g) || []).length >= 7 &&
    sql40.includes("'SOD_FLEET_EXPENSE_APPROVAL'"),
  'Migration 0040 seeds 7 fleet.* permissions and SOD_FLEET_EXPENSE_APPROVAL'
);
assert(
  sql40.includes('enforce_fleet_audit_event_immutability'),
  'Migration 0040 attaches immutable append-only trigger to fleet_audit_events'
);

const openapiText = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiText.includes('/fleet/overview') &&
    openapiText.includes('/fleet/compliance-rules') &&
    openapiText.includes('/fleet/trips') &&
    openapiText.includes('/fleet/fuel-expenses/{id}/decision'),
  'OpenAPI documents fleet overview, compliance, trips, and SoD expense endpoints'
);

const policyCheck = verifyPolicy(repoRoot);
assert(
  policyCheck.passed,
  `Static policy check passed (${policyCheck.filesScanned} files scanned)`,
  policyCheck.violations.map((v) => `${v.file}: ${v.rule}`).join('; ')
);

try {
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      'vitest',
      'run',
      'tests/unit/server/fleetOperationsEngine.test.js',
      'tests/integration/sales/fleetOperationsCompliance.test.js'
    ],
    { cwd: repoRoot, stdio: 'inherit', shell: process.platform === 'win32' }
  );
  assert(true, 'Fleet unit & live PostgreSQL integration tests passed');
} catch (err) {
  assert(false, 'Fleet unit & live PostgreSQL integration tests passed', err.message);
}

console.log('\n----------------------------------------------------');
console.log(`PHASE 45 GATE SUMMARY: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('----------------------------------------------------\n');

process.exit(failedTests > 0 ? 1 : 0);
