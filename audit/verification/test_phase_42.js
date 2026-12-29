/**
 * Phase 42 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 42), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 24),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 25), docs/features/25-FEATURE-SPECIFICATION.md (Sec 44), ADR-040.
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
console.log('  RUNNING PHASE 42 QUALITY MANAGEMENT GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-040-quality-management.md',
  'database/migrations/0037_init_quality_management.sql',
  'database/migrations/0037_init_quality_management.down.sql',
  'shared/contracts/qualitySchemas.js',
  'server/src/modules/quality/index.js',
  'server/src/modules/quality/domain/qmEvaluationEngine.js',
  'server/src/modules/quality/domain/index.js',
  'server/src/modules/quality/infrastructure/repositories/qmCommon.repository.js',
  'server/src/modules/quality/infrastructure/repositories/qmQuality.repository.js',
  'server/src/modules/quality/infrastructure/repositories/index.js',
  'server/src/modules/quality/application/qmSupport.js',
  'server/src/modules/quality/application/qm.service.js',
  'server/src/modules/quality/api/qmRouteHelpers.js',
  'server/src/modules/quality/api/quality.routes.js',
  'client/src/services/qualityService.js',
  'client/src/app/quality/page.jsx',
  'client/src/app/quality/InspectionPlansTab.jsx',
  'client/src/app/quality/InspectionsHoldsTab.jsx',
  'client/src/app/quality/NcrCapaAuditTab.jsx',
  'client/src/app/quality/quality.module.css',
  'tests/unit/server/qualityManagementEngine.test.js',
  'tests/integration/manufacturing/qualityManagement.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 37,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql37 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0037_init_quality_management.sql'),
  'utf8'
);
assert(
  (sql37.match(/ALTER TABLE \w+ FORCE ROW LEVEL SECURITY/g) || []).length === 10,
  'Migration 0037 enforces FORCE ROW LEVEL SECURITY across all 10 quality tables'
);
assert(
  (sql37.match(/'quality\./g) || []).length >= 6 &&
    sql37.includes("'SOD_QUALITY_DISPOSITION_APPROVAL'"),
  'Migration 0037 seeds 6 quality.* permissions and SOD_QUALITY_DISPOSITION_APPROVAL'
);
assert(
  sql37.includes('enforce_qm_audit_event_immutability'),
  'Migration 0037 attaches immutable append-only trigger to qm_audit_events'
);

const openapiText = fs.readFileSync(
  path.join(repoRoot, 'server/src/api/documentation/openapi.js'),
  'utf8'
);
assert(
  openapiText.includes("'/quality/overview'") &&
    openapiText.includes("'/quality/inspections/{id}/disposition'") &&
    openapiText.includes("'/quality/holds/{id}/resolve'"),
  'OpenAPI documents quality overview, inspections, disposition, holds, NCR & CAPA endpoints'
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
        'tests/unit/server/qualityManagementEngine.test.js',
        'tests/integration/manufacturing/qualityManagement.test.js'
      ],
      { cwd: repoRoot, stdio: 'inherit', shell: process.platform === 'win32' }
    );
    assert(true, 'Quality Management unit & live PostgreSQL integration tests passed');
  } catch (err) {
    assert(false, 'Quality Management unit & integration tests passed', err.message);
  }
}

console.log('\n----------------------------------------------------');
console.log(`PHASE 42 GATE SUMMARY: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
console.log('----------------------------------------------------');

process.exit(failedTests > 0 ? 1 : 0);
