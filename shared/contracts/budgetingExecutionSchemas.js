'use strict';

const { z } = require('zod');
const {
  BUDGET_TYPES,
  BUDGET_SCOPE_TYPES,
  uuidSchema,
  isoDateSchema,
  nonNegativeDecimalField
} = require('./budgetingSetupSchemas');

const BUDGET_CONSUMPTION_EVENT_TYPES = Object.freeze([
  'COMMITMENT',
  'ACTUAL',
  'RELEASE',
  'REVERSAL',
  'CHECK_WARN'
]);

const BUDGET_SCENARIO_TYPES = Object.freeze([
  'BASELINE',
  'OPTIMISTIC',
  'CONSERVATIVE',
  'STRESS_TEST',
  'CUSTOM'
]);

const submitBudgetVersionSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const decideBudgetVersionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'RETURN']),
  reason: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const activateBudgetVersionSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const archiveRestoreBudgetSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const checkOrConsumeBudgetSchema = z.object({
  budgetId: uuidSchema,
  glAccountId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  costCenterId: uuidSchema.optional().nullable(),
  projectCode: z.string().trim().max(64).optional().nullable(),
  transactionDate: isoDateSchema,
  amount: nonNegativeDecimalField,
  eventType: z.enum(BUDGET_CONSUMPTION_EVENT_TYPES).optional().default('COMMITMENT'),
  commit: z.boolean().optional().default(true),
  sourceModule: z.string().trim().min(2).max(48).optional().default('PROCUREMENT'),
  sourceDocumentType: z.string().trim().min(2).max(48).optional().default('PURCHASE_ORDER'),
  sourceDocumentId: uuidSchema.optional().nullable(),
  sourceDocumentNumber: z.string().trim().max(64).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const createBudgetForecastSchema = z.object({
  budgetId: uuidSchema,
  baseVersionId: uuidSchema.optional(),
  forecastCode: z.string().trim().min(2).max(64).optional(),
  name: z.string().trim().min(2).max(160),
  scenarioType: z.enum(BUDGET_SCENARIO_TYPES).optional().default('BASELINE'),
  growthAdjustmentPct: z.coerce.number().min(-100).max(500).optional().default(0),
  costAdjustmentPct: z.coerce.number().min(-100).max(500).optional().default(0),
  notes: z.string().trim().max(1000).optional().nullable()
});

const budgetListQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  budgetType: z.enum(BUDGET_TYPES).optional(),
  scopeType: z.enum(BUDGET_SCOPE_TYPES).optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

const budgetVarianceQuerySchema = z.object({
  budgetId: uuidSchema.optional(),
  versionId: uuidSchema.optional(),
  asOfDate: isoDateSchema.optional()
});

module.exports = {
  BUDGET_CONSUMPTION_EVENT_TYPES,
  BUDGET_SCENARIO_TYPES,
  submitBudgetVersionSchema,
  decideBudgetVersionSchema,
  activateBudgetVersionSchema,
  archiveRestoreBudgetSchema,
  checkOrConsumeBudgetSchema,
  createBudgetForecastSchema,
  budgetListQuerySchema,
  budgetVarianceQuerySchema
};
