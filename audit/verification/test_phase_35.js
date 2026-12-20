/**
 * Phase 35 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 35), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 18),
 * docs/modules/23-MODULES-SPECIFICATION.md (Module 17), docs/features/25-FEATURE-SPECIFICATION.md (Sec 35),
 * docs/industries/24-INDUSTRY-SPECIFICATION.md (Sec 36), ADR-033.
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
console.log('  RUNNING PHASE 35 TAX CONFIGURATION & PROCESSING');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-033-tax-configuration-and-processing.md',
  'database/migrations/0030_init_tax_configuration_and_processing.sql',
  'database/migrations/0030_init_tax_configuration_and_processing.down.sql',
  'shared/contracts/taxConfigSchemas.js',
  'shared/contracts/taxProcessingSchemas.js',
  'server/src/modules/tax/index.js',
  'server/src/modules/tax/domain/taxCalculationEngine.js',
  'server/src/modules/tax/domain/taxLifecycleEngine.js',
  'server/src/modules/tax/domain/index.js',
  'server/src/modules/tax/infrastructure/repositories/taxCommon.repository.js',
  'server/src/modules/tax/infrastructure/repositories/taxConfig.repository.js',
  'server/src/modules/tax/infrastructure/repositories/taxProcessing.repository.js',
  'server/src/modules/tax/infrastructure/repositories/index.js',
  'server/src/modules/tax/application/taxSupport.js',
  'server/src/modules/tax/application/taxConfig.service.js',
  'server/src/modules/tax/application/taxProcessing.service.js',
  'server/src/modules/tax/application/tax.service.js',
  'server/src/modules/tax/api/taxRouteHelpers.js',
  'server/src/modules/tax/api/tax.routes.js',
  'client/src/services/taxService.js',
  'client/src/app/tax/page.jsx',
  'client/src/app/tax/TaxConfigTab.jsx',
  'client/src/app/tax/ExemptionsCalcTab.jsx',
  'client/src/app/tax/TaxLedgerReportsTab.jsx',
  'client/src/app/tax/tax.module.css',
  'tests/unit/server/taxCalculationEngine.test.js',
  'tests/integration/tax/taxManagement.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 30,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql30 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0030_init_tax_configuration_and_processing.sql'),
  'utf8'
);
assert(
  (sql30.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 11,
  'Migration 0030 enforces FORCE ROW LEVEL SECURITY across all 11 Tax tables'
);
assert(
  sql30.includes('enforce_tax_tx_immutability') &&
    sql30.includes('enforce_tax_event_immutability'),
  'Migration 0030 enforces PostgreSQL immutability triggers on posted tax snapshots and audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const taxPerms = [
  'FINANCE_TAX_VIEW',
  'FINANCE_TAX_CONFIG_MANAGE',
  'FINANCE_TAX_EXEMPTION_MANAGE',
  'FINANCE_TAX_EXEMPTION_APPROVE',
  'FINANCE_TAX_CALCULATE',
  'FINANCE_TAX_POST',
  'FINANCE_TAX_REVERSE',
  'FINANCE_TAX_EXPORT'
];
assert(
  taxPerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 8 Phase 35 finance.tax.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_TAX_EXEMPTION_APPROVAL') &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_TAX_POST_MAKER_CHECKER'),
  'Maker-Checker Tax SoD policies registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/tax/jurisdictions']) &&
    Boolean(spec.paths['/tax/codes']) &&
    Boolean(spec.paths['/tax/groups']) &&
    Boolean(spec.paths['/tax/exemptions']) &&
    Boolean(spec.paths['/tax/calculate']) &&
    Boolean(spec.paths['/tax/reports/summary']) &&
    Boolean(spec.paths['/tax/reports/export']),
  'OpenAPI documents Tax jurisdictions, codes, groups, exemptions, calculation, summary, and CSV export'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/taxCalculationEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 35 Vitest Tax unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 35 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
