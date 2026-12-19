'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString, parsePositiveDecimalString } = require('./inventorySchemas');

const BUDGET_TYPES = Object.freeze([
  'ANNUAL',
  'DEPARTMENTAL',
  'PROJECT',
  'COST_CENTER',
  'ACCOUNT',
  'OPERATIONAL'
]);

const BUDGET_SCOPE_TYPES = Object.freeze([
  'ORGANIZATION',
  'COMPANY',
  'BRANCH',
  'DEPARTMENT',
  'COST_CENTER',
  'PROJECT'
]);

const BUDGET_POLICY_DIMENSIONS = Object.freeze([
  'ORGANIZATION',
  'COMPANY',
  'BRANCH',
  'DEPARTMENT',
  'COST_CENTER',
  'PROJECT',
  'ACCOUNT'
]);

const BUDGET_ENFORCEMENT_MODES = Object.freeze(['NONE', 'WARN', 'BLOCK']);

const BUDGET_VERSION_STATUSES = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'RETURNED',
  'REJECTED',
  'APPROVED',
  'ACTIVE',
  'SUPERSEDED',
  'ARCHIVED'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const positiveDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a strictly positive decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const nonNegativeDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const createBudgetControlPolicySchema = z.object({
  policyCode: z.string().trim().min(2).max(48),
  name: z.string().trim().min(2).max(160),
  dimensionType: z.enum(BUDGET_POLICY_DIMENSIONS).optional().default('ORGANIZATION'),
  enforcementMode: z.enum(BUDGET_ENFORCEMENT_MODES),
  warningThresholdPct: z.coerce.number().min(0).max(500).optional().default(80),
  blockThresholdPct: z.coerce.number().min(0).max(500).optional().default(100),
  includeCommitments: z.boolean().optional().default(true),
  defaultCurrency: z.string().trim().length(3).toUpperCase().optional().default('PKR'),
  description: z.string().trim().max(500).optional().nullable()
});

const updateBudgetControlPolicySchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  enforcementMode: z.enum(BUDGET_ENFORCEMENT_MODES).optional(),
  warningThresholdPct: z.coerce.number().min(0).max(500).optional(),
  blockThresholdPct: z.coerce.number().min(0).max(500).optional(),
  includeCommitments: z.boolean().optional(),
  isActive: z.boolean().optional(),
  description: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const budgetAllocationLineInputSchema = z
  .object({
    glAccountId: uuidSchema.optional().nullable(),
    fiscalPeriodId: uuidSchema.optional().nullable(),
    departmentId: uuidSchema.optional().nullable(),
    costCenterId: uuidSchema.optional().nullable(),
    projectCode: z.string().trim().max(64).optional().nullable(),
    periodStartDate: isoDateSchema,
    periodEndDate: isoDateSchema,
    allocatedAmount: nonNegativeDecimalField,
    notes: z.string().trim().max(400).optional().nullable()
  })
  .refine((line) => line.periodEndDate >= line.periodStartDate, {
    message: 'Allocation periodEndDate must be on or after periodStartDate.'
  });

const createBudgetSchema = z
  .object({
    companyId: uuidSchema.optional().nullable(),
    branchId: uuidSchema.optional().nullable(),
    departmentId: uuidSchema.optional().nullable(),
    costCenterId: uuidSchema.optional().nullable(),
    fiscalYearId: uuidSchema.optional().nullable(),
    controlPolicyId: uuidSchema.optional().nullable(),
    budgetCode: z.string().trim().min(2).max(64).optional(),
    name: z.string().trim().min(2).max(200),
    budgetType: z.enum(BUDGET_TYPES).optional().default('ANNUAL'),
    scopeType: z.enum(BUDGET_SCOPE_TYPES).optional().default('ORGANIZATION'),
    projectCode: z.string().trim().max(64).optional().nullable(),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    currencyCode: z.string().trim().length(3).toUpperCase().optional().default('PKR'),
    versionLabel: z.string().trim().min(1).max(120).optional().default('Baseline v1'),
    notes: z.string().trim().max(1000).optional().nullable(),
    lines: z.array(budgetAllocationLineInputSchema).min(1).max(500),
    submitImmediately: z.boolean().optional().default(false),
    idempotencyKey: z.string().trim().min(4).max(128).optional()
  })
  .refine((b) => b.endDate >= b.startDate, {
    message: 'Budget endDate must be on or after startDate.'
  });

const updateBudgetVersionSchema = z.object({
  versionLabel: z.string().trim().min(1).max(120).optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(budgetAllocationLineInputSchema).min(1).max(500).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createBudgetRevisionSchema = z.object({
  sourceVersionId: uuidSchema.optional(),
  versionLabel: z.string().trim().min(1).max(120).optional(),
  revisionReason: z.string().trim().min(3).max(500),
  lines: z.array(budgetAllocationLineInputSchema).min(1).max(500).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

module.exports = {
  BUDGET_TYPES,
  BUDGET_SCOPE_TYPES,
  BUDGET_POLICY_DIMENSIONS,
  BUDGET_ENFORCEMENT_MODES,
  BUDGET_VERSION_STATUSES,
  uuidSchema,
  isoDateSchema,
  positiveDecimalField,
  nonNegativeDecimalField,
  createBudgetControlPolicySchema,
  updateBudgetControlPolicySchema,
  budgetAllocationLineInputSchema,
  createBudgetSchema,
  updateBudgetVersionSchema,
  createBudgetRevisionSchema
};
