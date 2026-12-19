/**
 * Phase 34 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 34), docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md (Sec 17),
 * docs/13-DATA-MODEL.md (#65), docs/14-API-SPECIFICATION.md (BUDGET_EXCEEDED), docs/19-REPORTING-BI.md (Sec 51-56, 87), ADR-032.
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
console.log('  RUNNING PHASE 34 BUDGETING & COST CONTROLS CHECK');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-032-budgeting-and-cost-controls.md',
  'database/migrations/0029_init_budgeting_and_cost_controls.sql',
  'database/migrations/0029_init_budgeting_and_cost_controls.down.sql',
  'shared/contracts/budgetingSetupSchemas.js',
  'shared/contracts/budgetingExecutionSchemas.js',
  'server/src/modules/budgeting/index.js',
  'server/src/modules/budgeting/domain/budgetVersionEngine.js',
  'server/src/modules/budgeting/domain/budgetControlEngine.js',
  'server/src/modules/budgeting/domain/index.js',
  'server/src/modules/budgeting/infrastructure/repositories/budgetingCommon.repository.js',
  'server/src/modules/budgeting/infrastructure/repositories/budgetingSetup.repository.js',
  'server/src/modules/budgeting/infrastructure/repositories/budgetingExecution.repository.js',
  'server/src/modules/budgeting/infrastructure/repositories/index.js',
  'server/src/modules/budgeting/application/budgetingSupport.js',
  'server/src/modules/budgeting/application/budgetingSetup.service.js',
  'server/src/modules/budgeting/application/budgetingExecution.service.js',
  'server/src/modules/budgeting/application/budgeting.service.js',
  'server/src/modules/budgeting/api/budgetingRouteHelpers.js',
  'server/src/modules/budgeting/api/budgeting.routes.js',
  'client/src/services/budgetingService.js',
  'client/src/app/budgeting/page.jsx',
  'client/src/app/budgeting/BudgetsVersionsTab.jsx',
  'client/src/app/budgeting/VarianceForecastsTab.jsx',
  'client/src/app/budgeting/PoliciesConsumptionsTab.jsx',
  'client/src/app/budgeting/budgeting.module.css',
  'tests/unit/server/budgetingControlEngine.test.js',
  'tests/integration/budgeting/budgetingControls.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 29,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql29 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0029_init_budgeting_and_cost_controls.sql'),
  'utf8'
);
assert(
  (sql29.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 9,
  'Migration 0029 enforces FORCE ROW LEVEL SECURITY across all 9 Budgeting tables'
);
assert(
  sql29.includes('enforce_budget_version_immutability') &&
    sql29.includes('enforce_budget_consumption_immutability') &&
    sql29.includes('enforce_budget_event_immutability'),
  'Migration 0029 enforces PostgreSQL immutability triggers on versions, consumptions, and audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const budgetPerms = [
  'FINANCE_BUDGETING_VIEW',
  'FINANCE_BUDGETING_POLICY_MANAGE',
  'FINANCE_BUDGETING_MANAGE',
  'FINANCE_BUDGETING_SUBMIT',
  'FINANCE_BUDGETING_APPROVE',
  'FINANCE_BUDGETING_ACTIVATE',
  'FINANCE_BUDGETING_CONSUME',
  'FINANCE_BUDGETING_FORECAST_MANAGE',
  'FINANCE_BUDGETING_EXPORT'
];
assert(
  budgetPerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 9 Phase 34 finance.budgeting.* permissions exported cleanly'
);
assert(
  shared.ERROR_CODES.BUDGET_EXCEEDED === 'BUDGET_EXCEEDED',
  'ERROR_CODES.BUDGET_EXCEEDED matches API specification cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_BUDGET_VERSION_APPROVAL'),
  'Maker-Checker SOD_BUDGET_VERSION_APPROVAL policy registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/budgeting/budgets']) &&
    Boolean(spec.paths['/budgeting/policies']) &&
    Boolean(spec.paths['/budgeting/check']) &&
    Boolean(spec.paths['/budgeting/variance']) &&
    Boolean(spec.paths['/budgeting/forecasts']),
  'OpenAPI documents Budgeting budgets, policies, threshold check, variance, and forecasts'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/budgetingControlEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 34 Vitest Budgeting unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 34 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
