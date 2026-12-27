/**
 * Phase 40 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 40), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 22),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 23), docs/features/25-FEATURE-SPECIFICATION.md (Sec 42),
 * docs/13-DATA-MODEL.md (#73), ADR-038.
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
console.log('  RUNNING PHASE 40 BILL OF MATERIALS GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-038-bill-of-materials.md',
  'database/migrations/0035_init_bill_of_materials.sql',
  'database/migrations/0035_init_bill_of_materials.down.sql',
  'shared/contracts/bomSchemas.js',
  'server/src/modules/bom/index.js',
  'server/src/modules/bom/domain/bomValidationEngine.js',
  'server/src/modules/bom/domain/bomExplosionEngine.js',
  'server/src/modules/bom/domain/index.js',
  'server/src/modules/bom/infrastructure/repositories/bomCommon.repository.js',
  'server/src/modules/bom/infrastructure/repositories/bomHeader.repository.js',
  'server/src/modules/bom/infrastructure/repositories/index.js',
  'server/src/modules/bom/application/bomSupport.js',
  'server/src/modules/bom/application/bom.service.js',
  'server/src/modules/bom/api/bomRouteHelpers.js',
  'server/src/modules/bom/api/bom.routes.js',
  'client/src/services/bomService.js',
  'client/src/app/bom/page.jsx',
  'client/src/app/bom/BomStructuresTab.jsx',
  'client/src/app/bom/BomExplosionTab.jsx',
  'client/src/app/bom/bom.module.css',
  'tests/unit/server/bomEngine.test.js',
  'tests/integration/manufacturing/bomStructures.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 35,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql35 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0035_init_bill_of_materials.sql'),
  'utf8'
);
assert(
  (sql35.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 7,
  'Migration 0035 enforces FORCE ROW LEVEL SECURITY across all 7 BOM tables'
);
assert(
  sql35.includes('enforce_bom_audit_event_immutability') &&
    sql35.includes('bom_revision_id'),
  'Migration 0035 enforces BOM audit immutability triggers and MO revision traceability links'
);

const shared = require(path.join(repoRoot, 'shared'));
const bomPerms = [
  'BOM_BOM_VIEW',
  'BOM_BOM_MANAGE',
  'BOM_BOM_APPROVE',
  'BOM_BOM_EXPLODE',
  'BOM_BOM_EXPORT'
];
assert(
  bomPerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 5 Phase 40 bom.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_BOM_APPROVAL'),
  'Maker-Checker BOM SoD policy registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/bom/headers']) &&
    Boolean(spec.paths['/bom/headers/{id}/revisions']) &&
    Boolean(spec.paths['/bom/revisions/{id}/submit']) &&
    Boolean(spec.paths['/bom/revisions/{id}/decide']) &&
    Boolean(spec.paths['/bom/revisions/{id}/explode']) &&
    Boolean(spec.paths['/bom/revisions/{id}/export']),
  'OpenAPI documents BOM headers, revisions, submission, SoD decision, explosion, and CSV export'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/bomEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 40 Vitest BOM unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 40 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
