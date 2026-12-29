/**
 * Phase 41 Automated Verification Test
 * Authority: docs/PHASES.md (Phase 41), docs/modules/23-MODULES-SPECIFICATION.md (Module 24),
 * docs/features/25-FEATURE-SPECIFICATION.md (Sec 43), ADR-039.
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
console.log('  RUNNING PHASE 41 PRODUCTION PLANNING GATE');
console.log('====================================================\n');

const requiredFiles = [
  'audit/adr/ADR-039-production-planning-scheduling.md',
  'database/migrations/0036_init_production_planning.sql',
  'database/migrations/0036_init_production_planning.down.sql',
  'shared/contracts/productionPlanningSchemas.js',
  'server/src/modules/production-planning/index.js',
  'server/src/modules/production-planning/domain/ppSchedulingEngine.js',
  'server/src/modules/production-planning/domain/index.js',
  'server/src/modules/production-planning/infrastructure/repositories/ppCommon.repository.js',
  'server/src/modules/production-planning/infrastructure/repositories/ppPlanning.repository.js',
  'server/src/modules/production-planning/infrastructure/repositories/index.js',
  'server/src/modules/production-planning/application/ppSupport.js',
  'server/src/modules/production-planning/application/pp.service.js',
  'server/src/modules/production-planning/api/ppRouteHelpers.js',
  'server/src/modules/production-planning/api/productionPlanning.routes.js',
  'client/src/services/productionPlanningService.js',
  'client/src/app/planning/page.jsx',
  'client/src/app/planning/DemandCapacityTab.jsx',
  'client/src/app/planning/SchedulesBottlenecksTab.jsx',
  'client/src/app/planning/planning.module.css',
  'tests/unit/server/productionPlanningEngine.test.js',
  'tests/integration/manufacturing/productionPlanning.test.js'
];

requiredFiles.forEach((rel) => {
  const full = path.join(repoRoot, rel);
  assert(fs.existsSync(full) && fs.statSync(full).isFile(), `File exists: ${rel}`);
});

const migCheck = checkMigrations(repoRoot);
assert(
  migCheck.passed && migCheck.migrationCount >= 36,
  `Migration integrity check passes (${migCheck.migrationCount} SQL migrations verified)`,
  migCheck.violations.join('; ')
);

const sql36 = fs.readFileSync(
  path.join(repoRoot, 'database/migrations/0036_init_production_planning.sql'),
  'utf8'
);
assert(
  (sql36.match(/ALTER TABLE\s+[a-z_]+\s+FORCE ROW LEVEL SECURITY;/g) || []).length === 9,
  'Migration 0036 enforces FORCE ROW LEVEL SECURITY across all 9 Production Planning tables'
);
assert(
  sql36.includes('enforce_pp_audit_event_immutability'),
  'Migration 0036 enforces PostgreSQL append-only immutability triggers on planning audit events'
);

const shared = require(path.join(repoRoot, 'shared'));
const planningPerms = [
  'PLANNING_SCHEDULE_VIEW',
  'PLANNING_SCHEDULE_MANAGE',
  'PLANNING_SCHEDULE_APPROVE',
  'PLANNING_SCHEDULE_RELEASE',
  'PLANNING_SCHEDULE_EXPORT'
];
assert(
  planningPerms.every((k) => Boolean(shared.PERMISSIONS[k])),
  'All 5 Phase 41 planning.* permissions exported cleanly'
);
assert(
  shared.DEFAULT_SOD_POLICIES.some((p) => p.code === 'SOD_PLANNING_SCHEDULE_APPROVAL'),
  'Maker-Checker Production Planning SoD policy registered cleanly'
);

const { buildOpenApiSpec } = require(
  path.join(repoRoot, 'server/src/api/documentation/openapi')
);
const spec = buildOpenApiSpec();
assert(
  Boolean(spec.paths['/planning/capacity-calendars']) &&
    Boolean(spec.paths['/planning/demand-plans']) &&
    Boolean(spec.paths['/planning/schedules']) &&
    Boolean(spec.paths['/planning/schedules/{id}/decide']) &&
    Boolean(spec.paths['/planning/schedules/{id}/replan']) &&
    Boolean(spec.paths['/planning/planned-orders/{id}/reschedule']) &&
    Boolean(spec.paths['/planning/planned-orders/{id}/release']) &&
    Boolean(spec.paths['/planning/schedules/{id}/export']),
  'OpenAPI documents capacity calendars, demand plans, schedules, SoD decision, replan, reschedule, release, and CSV export'
);

const policyRes = verifyPolicy(repoRoot);
assert(policyRes.passed, 'Static policy check (JS-only, No-Tailwind, secrets) passes');

if (!process.env.SKIP_VITEST_GATE) {
  let vitestPassed = false;
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vitest', 'run', 'tests/unit/server/productionPlanningEngine.test.js'],
      { cwd: repoRoot, stdio: 'pipe', shell: true }
    );
    vitestPassed = true;
  } catch {
    vitestPassed = false;
  }
  assert(vitestPassed, 'Phase 41 Vitest Production Planning unit test suite passes cleanly');
}

console.log('\n====================================================');
console.log(`PHASE 41 SUMMARY: ${passedTests}/${totalTests} checks passed, ${failedTests} failed.`);
console.log('====================================================');
if (failedTests > 0) process.exit(1);
