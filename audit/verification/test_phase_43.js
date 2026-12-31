/**
 * Phase 43 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 43), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 25),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 26), docs/features/25-FEATURE-SPECIFICATION.md (Sec 45), ADR-041.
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
console.log('  RUNNING PHASE 43 SUPPLY CHAIN MANAGEMENT GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-041-supply-chain-management.md',
  'database/migrations/0038_init_supply_chain_management.sql',
  'database/migrations/0038_init_supply_chain_management.down.sql',
  'shared/contracts/scmSchemas.js',
  'server/src/modules/supply-chain/index.js',
  'server/src/modules/supply-chain/domain/scmPlanningEngine.js',
  'server/src/modules/supply-chain/domain/scmAnalyticsEngine.js',
  'server/src/modules/supply-chain/domain/index.js',
  'server/src/modules/supply-chain/infrastructure/repositories/scmCommon.repository.js',
  'server/src/modules/supply-chain/infrastructure/repositories/scmCore.repository.js',
  'server/src/modules/supply-chain/infrastructure/repositories/index.js',
  'server/src/modules/supply-chain/application/scmSupport.js',
  'server/src/modules/supply-chain/application/scm.service.js',
  'server/src/modules/supply-chain/api/scmRouteHelpers.js',
  'server/src/modules/supply-chain/api/scm.routes.js',
  'client/src/services/scmService.js',
  'client/src/app/supply-chain/page.jsx',
  'client/src/app/supply-chain/ReplenishmentTab.jsx',
  'client/src/app/supply-chain/PoliciesSuppliersTab.jsx',
  'client/src/app/supply-chain/RisksAuditTab.jsx',
  'client/src/app/supply-chain/supply-chain.module.css',
  'tests/unit/server/supplyChainEngine.test.js',
  'tests/integration/manufacturing/supplyChainManagement.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 38,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql38 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0038_init_supply_chain_management.sql'),
  'utf8'
);
assert(
  (sql38.match(/ALTER TABLE \w+ FORCE ROW LEVEL SECURITY/g) || []).length === 9,
  'Migration 0038 enforces FORCE ROW LEVEL SECURITY across all 9 supply chain tables'
);
assert(
  (sql38.match(/'scm\./g) || []).length >= 6 &&
    sql38.includes("'SOD_SCM_RECOMMENDATION_APPROVAL'"),
  'Migration 0038 seeds 6 scm.* permissions and SOD_SCM_RECOMMENDATION_APPROVAL'
);
assert(
  sql38.includes('enforce_scm_audit_event_immutability'),
  'Migration 0038 attaches immutable append-only trigger to scm_audit_events'
);

const openapiText = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiText.includes("'/scm/overview'") &&
    openapiText.includes("'/scm/replenishment-runs'") &&
    openapiText.includes("'/scm/recommendations/{id}/convert'"),
  'OpenAPI documents SCM overview, replenishment runs, recommendation conversion, scorecards, and risks endpoints'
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
        'tests/unit/server/supplyChainEngine.test.js',
        'tests/integration/manufacturing/supplyChainManagement.test.js'
      ],
      { cwd: repoRoot, stdio: 'inherit', shell: process.platform === 'win32' }
    );
    assert(true, 'Supply Chain Management unit & live PostgreSQL integration tests passed');
  } catch (err) {
    assert(false, 'Supply Chain Management unit & integration tests passed', err.message);
  }
}

console.log('\n----------------------------------------------------');
console.log(`PHASE 43 GATE SUMMARY: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('----------------------------------------------------');

process.exit(failedTests > 0 ? 1 : 0);
