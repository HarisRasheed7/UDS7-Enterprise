/**
 * Phase 33 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 33), docs/modules/23-MODULES-SPECIFICATION.md (Sec 19 / Expense Management), ADR-031.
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
console.log('  RUNNING PHASE 33 EXPENSE MANAGEMENT CHECK');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-031-expense-management-and-reimbursements.md',
  'database/migrations/0028_init_expense_management.sql',
  'database/migrations/0028_init_expense_management.down.sql',
  'shared/contracts/expenseSetupSchemas.js',
  'shared/contracts/expenseClaimSchemas.js',
  'shared/contracts/expenseReimbursementSchemas.js',
  'server/src/modules/expenses/index.js',
  'server/src/modules/expenses/domain/expensePolicyEngine.js',
  'server/src/modules/expenses/domain/expenseLifecycleEngine.js',
  'server/src/modules/expenses/domain/index.js',
  'server/src/modules/expenses/infrastructure/repositories/expenseCommon.repository.js',
  'server/src/modules/expenses/infrastructure/repositories/expenseSetup.repository.js',
  'server/src/modules/expenses/infrastructure/repositories/expenseClaim.repository.js',
  'server/src/modules/expenses/infrastructure/repositories/expenseReimbursement.repository.js',
  'server/src/modules/expenses/infrastructure/repositories/index.js',
  'server/src/modules/expenses/application/expenseSupport.js',
  'server/src/modules/expenses/application/expenseSetup.service.js',
  'server/src/modules/expenses/application/expenseClaim.service.js',
  'server/src/modules/expenses/application/expenseReimbursement.service.js',
  'server/src/modules/expenses/application/expense.service.js',
  'server/src/modules/expenses/api/expenseRouteHelpers.js',
  'server/src/modules/expenses/api/expenses.routes.js',
  'client/src/services/expenseService.js',
  'client/src/app/expenses/page.jsx',
  'client/src/app/expenses/ClaimsApprovalsTab.jsx',
  'client/src/app/expenses/AdvancesReimbursementsTab.jsx',
  'client/src/app/expenses/SetupReconciliationTab.jsx',
  'client/src/app/expenses/expenses.module.css',
  'tests/unit/server/expensePolicyEngine.test.js',
  'tests/integration/expenses/expenseManagement.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 28,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql28 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0028_init_expense_management.sql'),
  'utf8'
);
assert(
  (sql28.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 10,
  'Migration 0028 enforces FORCE ROW LEVEL SECURITY across all 10 Expense tables'
);
assert(
  sql28.includes('enforce_expense_claim_immutability') &&
    sql28.includes('enforce_expense_reimbursement_immutability') &&
    sql28.includes('enforce_expense_event_immutability'),
  'Migration 0028 enforces PostgreSQL immutability triggers on claims, reimbursements, and audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const expensePerms = [
  'FINANCE_EXPENSES_VIEW',
  'FINANCE_EXPENSES_CONFIG_MANAGE',
  'FINANCE_EXPENSES_CLAIM_MANAGE',
  'FINANCE_EXPENSES_CLAIM_APPROVE',
  'FINANCE_EXPENSES_ADVANCE_MANAGE',
  'FINANCE_EXPENSES_REIMBURSE',
  'FINANCE_EXPENSES_POST',
  'FINANCE_EXPENSES_REVERSE',
  'FINANCE_EXPENSES_RECONCILE'
];
assert(
  expensePerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 9 Phase 33 finance.expenses.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_EXPENSE_CLAIM_APPROVAL') &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_EXPENSE_REIMBURSEMENT_RELEASE') &&
    shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_EXPENSE_APPROVER_REIMBURSEMENT'),
  'All 3 Maker-Checker Expense SoD policies registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/expenses/claims']) &&
    Boolean(spec.paths['/expenses/claims/{id}/recall']) &&
    Boolean(spec.paths['/expenses/reimbursements']) &&
    Boolean(spec.paths['/expenses/reconcile']),
  'OpenAPI documents Expense claims, recall, reimbursements, and GL reconciliation endpoints'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/expensePolicyEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 33 Vitest Expense Management unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 33 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
