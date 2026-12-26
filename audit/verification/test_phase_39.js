/**
 * Phase 39 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 39), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 22 & Sec 23),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 22 & Sec 52.6), docs/features/25-FEATURE-SPECIFICATION.md (Sec 41 & Sec 43),
 * docs/13-DATA-MODEL.md (#72 & #74), ADR-037.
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
console.log('  RUNNING PHASE 39 MANUFACTURING & MRP GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-037-manufacturing-mrp.md',
  'database/migrations/0034_init_manufacturing_mrp.sql',
  'database/migrations/0034_init_manufacturing_mrp.down.sql',
  'shared/contracts/manufacturingSchemas.js',
  'server/src/modules/manufacturing/index.js',
  'server/src/modules/manufacturing/domain/mfgCalculationEngine.js',
  'server/src/modules/manufacturing/domain/mfgMrpEngine.js',
  'server/src/modules/manufacturing/domain/mfgAccountingEngine.js',
  'server/src/modules/manufacturing/domain/index.js',
  'server/src/modules/manufacturing/infrastructure/repositories/mfgCommon.repository.js',
  'server/src/modules/manufacturing/infrastructure/repositories/mfgSetup.repository.js',
  'server/src/modules/manufacturing/infrastructure/repositories/mfgOrder.repository.js',
  'server/src/modules/manufacturing/infrastructure/repositories/mfgMrp.repository.js',
  'server/src/modules/manufacturing/infrastructure/repositories/index.js',
  'server/src/modules/manufacturing/application/mfgSupport.js',
  'server/src/modules/manufacturing/application/mfgSetup.service.js',
  'server/src/modules/manufacturing/application/mfgOrder.service.js',
  'server/src/modules/manufacturing/application/mfgMrp.service.js',
  'server/src/modules/manufacturing/application/manufacturing.service.js',
  'server/src/modules/manufacturing/api/mfgRouteHelpers.js',
  'server/src/modules/manufacturing/api/manufacturing.routes.js',
  'client/src/services/manufacturingService.js',
  'client/src/app/manufacturing/page.jsx',
  'client/src/app/manufacturing/WorkCentersRoutingsTab.jsx',
  'client/src/app/manufacturing/ProductionOrdersTab.jsx',
  'client/src/app/manufacturing/MrpPlanningTab.jsx',
  'client/src/app/manufacturing/manufacturing.module.css',
  'tests/unit/server/manufacturingMrpEngine.test.js',
  'tests/integration/manufacturing/manufacturingMrp.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 34,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql34 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0034_init_manufacturing_mrp.sql'),
  'utf8'
);
assert(
  (sql34.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 14,
  'Migration 0034 enforces FORCE ROW LEVEL SECURITY across all 14 Manufacturing & MRP tables'
);
assert(
  sql34.includes('enforce_mfg_audit_event_immutability'),
  'Migration 0034 enforces PostgreSQL append-only immutability triggers on manufacturing audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const mfgPerms = [
  'MFG_MANUFACTURING_VIEW',
  'MFG_CONFIG_MANAGE',
  'MFG_ORDER_MANAGE',
  'MFG_ORDER_APPROVE',
  'MFG_EXECUTION_POST',
  'MFG_MRP_RUN',
  'MFG_MRP_CONVERT'
];
assert(
  mfgPerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 7 Phase 39 mfg.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_MFG_ORDER_APPROVAL'),
  'Maker-Checker Manufacturing SoD policy registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/manufacturing/control-settings']) &&
    Boolean(spec.paths['/manufacturing/work-centers']) &&
    Boolean(spec.paths['/manufacturing/routings']) &&
    Boolean(spec.paths['/manufacturing/orders']) &&
    Boolean(spec.paths['/manufacturing/orders/{id}/decide']) &&
    Boolean(spec.paths['/manufacturing/orders/{id}/issue-materials']) &&
    Boolean(spec.paths['/manufacturing/orders/{id}/record-output']) &&
    Boolean(spec.paths['/manufacturing/mrp/runs']) &&
    Boolean(spec.paths['/manufacturing/mrp/suggestions/{id}/convert']),
  'OpenAPI documents manufacturing controls, work centers, routings, orders, material issue, output receipt, and MRP'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/manufacturingMrpEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 39 Vitest Manufacturing & MRP unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 39 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
