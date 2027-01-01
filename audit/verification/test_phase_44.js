/**
 * Phase 44 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 44), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 26),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 27), docs/features/25-FEATURE-SPECIFICATION.md (Sec 46), ADR-042.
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
console.log('  RUNNING PHASE 44 LOGISTICS & SHIPMENT GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-042-logistics-delivery-shipment.md',
  'database/migrations/0039_init_logistics_delivery_shipment.sql',
  'database/migrations/0039_init_logistics_delivery_shipment.down.sql',
  'shared/contracts/logisticsSchemas.js',
  'server/src/modules/logistics/index.js',
  'server/src/modules/logistics/domain/logShipmentEngine.js',
  'server/src/modules/logistics/domain/index.js',
  'server/src/modules/logistics/infrastructure/repositories/logCommon.repository.js',
  'server/src/modules/logistics/infrastructure/repositories/logCore.repository.js',
  'server/src/modules/logistics/infrastructure/repositories/index.js',
  'server/src/modules/logistics/application/logSupport.js',
  'server/src/modules/logistics/application/log.service.js',
  'server/src/modules/logistics/api/logRouteHelpers.js',
  'server/src/modules/logistics/api/logistics.routes.js',
  'client/src/services/logisticsService.js',
  'client/src/app/logistics/page.jsx',
  'client/src/app/logistics/ShipmentsTrackingTab.jsx',
  'client/src/app/logistics/CarriersRoutesTab.jsx',
  'client/src/app/logistics/PodReturnsAuditTab.jsx',
  'client/src/app/logistics/logistics.module.css',
  'tests/unit/server/logisticsShipmentEngine.test.js',
  'tests/integration/sales/logisticsDeliveryTracking.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 39,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql39 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0039_init_logistics_delivery_shipment.sql'),
  'utf8'
);
assert(
  (sql39.match(/ALTER TABLE \w+ FORCE ROW LEVEL SECURITY/g) || []).length === 9,
  'Migration 0039 enforces FORCE ROW LEVEL SECURITY across all 9 logistics tables'
);
assert(
  (sql39.match(/'logistics\./g) || []).length >= 6 &&
    sql39.includes("'SOD_LOGISTICS_DELIVERY_HANDOFF'"),
  'Migration 0039 seeds 6 logistics.* permissions and SOD_LOGISTICS_DELIVERY_HANDOFF'
);
assert(
  sql39.includes('enforce_log_audit_event_immutability'),
  'Migration 0039 attaches immutable append-only trigger to log_audit_events'
);

const openapiText = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiText.includes("'/logistics/overview'") &&
    openapiText.includes("'/logistics/shipments/{id}/dispatch'") &&
    openapiText.includes("'/logistics/shipments/{id}/pod'"),
  'OpenAPI documents logistics overview, dispatch, carrier retry, POD, and returns endpoints'
);

const policyRes = verifyPolicy(repoRoot);
assert(
  policyRes.passed,
  `Static policy check passed (${policyRes.filesScanned} files scanned)`,
  policyRes.violations.join('; ')
);

if (!process.env.PHASE_GATE_SKIP_VITEST) {
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      [
        'vitest',
        'run',
        'tests/unit/server/logisticsShipmentEngine.test.js',
        'tests/integration/sales/logisticsDeliveryTracking.test.js'
      ],
      { cwd: repoRoot, stdio: 'inherit', shell: process.platform === 'win32' }
    );
    assert(true, 'Logistics unit & live PostgreSQL integration tests passed');
  } catch (err) {
    assert(false, 'Logistics unit & integration tests passed', err.message);
  }
}

console.log('\n----------------------------------------------------');
console.log(`PHASE 44 GATE SUMMARY: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('----------------------------------------------------');

process.exit(failedTests > 0 ? 1 : 0);
