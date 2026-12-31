'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const SCM_REPLENISHMENT_METHODS = Object.freeze([
  'MIN_MAX',
  'REORDER_POINT',
  'EOQ',
  'FIXED_INTERVAL'
]);
const SCM_POLICY_STATUSES = Object.freeze(['ACTIVE', 'INACTIVE', 'ARCHIVED']);
const SCM_RUN_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'PARTIALLY_EXECUTED',
  'EXECUTED',
  'SUPERSEDED'
]);
const SCM_ACTION_TYPES = Object.freeze(['PURCHASE', 'TRANSFER', 'EXPEDITE', 'NO_ACTION']);
const SCM_RECOMMENDATION_STATUSES = Object.freeze([
  'RECOMMENDED',
  'APPROVED',
  'REJECTED',
  'CONVERTED',
  'CANCELLED'
]);
const SCM_PRIORITIES = Object.freeze(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']);
const SCM_PERFORMANCE_TIERS = Object.freeze([
  'STRATEGIC',
  'PREFERRED',
  'APPROVED',
  'WATCHLIST',
  'RESTRICTED'
]);
const SCM_RISK_TYPES = Object.freeze([
  'SINGLE_SOURCE',
  'STOCKOUT_IMMINENT',
  'LEAD_TIME_SPIKE',
  'SUPPLIER_QUALITY_DROP',
  'SUPPLIER_CONCENTRATION',
  'CAPACITY_CONSTRAINT'
]);
const SCM_RISK_SEVERITIES = Object.freeze(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const SCM_RISK_STATUSES = Object.freeze(['OPEN', 'MITIGATING', 'MITIGATED', 'ACCEPTED', 'CLOSED']);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const currencyCodeSchema = z.string().trim().toUpperCase().length(3);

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
  const str = String(val).trim();
  if (!/^\d+(?:\.\d{1,4})?$/.test(str)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return Number(str).toFixed(4);
});

const createReplenishmentPolicySchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  policyCode: z.string().trim().min(2).max(64).optional(),
  productId: uuidSchema,
  uomId: uuidSchema,
  locationId: uuidSchema,
  warehouseId: uuidSchema.optional().nullable(),
  sourceWarehouseId: uuidSchema.optional().nullable(),
  preferredSupplierId: uuidSchema.optional().nullable(),
  replenishmentMethod: z.enum(SCM_REPLENISHMENT_METHODS).optional().default('REORDER_POINT'),
  minStockQty: nonNegativeDecimalField.optional().default('0.0000'),
  maxStockQty: nonNegativeDecimalField.optional().default('0.0000'),
  reorderPointQty: nonNegativeDecimalField.optional().default('0.0000'),
  safetyStockQty: nonNegativeDecimalField.optional().default('0.0000'),
  orderMultipleQty: positiveDecimalField.optional().default('1.0000'),
  leadTimeDays: z.number().int().min(0).max(3650).optional().default(7),
  reviewCycleDays: z.number().int().min(1).max(365).optional().default(14),
  serviceLevelPct: z.number().min(50).max(99.99).optional().default(95),
  annualDemandQty: nonNegativeDecimalField.optional().default('0.0000'),
  holdingCostRatePct: nonNegativeDecimalField.optional().default('20.0000'),
  orderingCostPkr: nonNegativeDecimalField.optional().default('500.0000'),
  unitCostPkr: nonNegativeDecimalField.optional().default('0.0000'),
  currencyCode: currencyCodeSchema.optional().default('PKR'),
  status: z.enum(SCM_POLICY_STATUSES).optional().default('ACTIVE'),
  notes: z.string().trim().max(2000).optional().nullable()
});

const updateReplenishmentPolicySchema = z.object({
  warehouseId: uuidSchema.optional().nullable(),
  sourceWarehouseId: uuidSchema.optional().nullable(),
  preferredSupplierId: uuidSchema.optional().nullable(),
  replenishmentMethod: z.enum(SCM_REPLENISHMENT_METHODS).optional(),
  minStockQty: nonNegativeDecimalField.optional(),
  maxStockQty: nonNegativeDecimalField.optional(),
  reorderPointQty: nonNegativeDecimalField.optional(),
  safetyStockQty: nonNegativeDecimalField.optional(),
  orderMultipleQty: positiveDecimalField.optional(),
  leadTimeDays: z.number().int().min(0).max(3650).optional(),
  reviewCycleDays: z.number().int().min(1).max(365).optional(),
  serviceLevelPct: z.number().min(50).max(99.99).optional(),
  annualDemandQty: nonNegativeDecimalField.optional(),
  holdingCostRatePct: nonNegativeDecimalField.optional(),
  orderingCostPkr: nonNegativeDecimalField.optional(),
  unitCostPkr: nonNegativeDecimalField.optional(),
  status: z.enum(SCM_POLICY_STATUSES).optional(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createReplenishmentRunSchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  runName: z.string().trim().min(2).max(160),
  horizonStart: isoDateSchema,
  horizonEnd: isoDateSchema,
  includeOpenSalesDemand: z.boolean().optional().default(true),
  includeManufacturingDemand: z.boolean().optional().default(true),
  submitImmediately: z.boolean().optional().default(false),
  notes: z.string().trim().max(2000).optional().nullable()
});

const decideReplenishmentRunSchema = z.object({
  decision: z.enum(['SUBMIT', 'APPROVE', 'REJECT', 'SUPERSEDE']),
  rejectionReason: z.string().trim().max(1000).optional().nullable()
});

const convertRecommendationSchema = z.object({
  targetType: z.enum(['PURCHASE_REQUISITION', 'WAREHOUSE_TRANSFER']).optional(),
  supplierId: uuidSchema.optional().nullable(),
  sourceWarehouseId: uuidSchema.optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable()
});

const evaluateSupplierScorecardSchema = z.object({
  companyId: uuidSchema,
  supplierId: uuidSchema,
  evaluationPeriod: z.string().trim().min(2).max(32).optional().default('QTR-CURRENT'),
  periodStart: isoDateSchema,
  periodEnd: isoDateSchema,
  promisedLeadTimeDays: z.number().min(0).max(365).optional().default(7),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createSupplyRiskSchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  riskType: z.enum(SCM_RISK_TYPES),
  severity: z.enum(SCM_RISK_SEVERITIES).optional().default('MEDIUM'),
  productId: uuidSchema.optional().nullable(),
  supplierId: uuidSchema.optional().nullable(),
  locationId: uuidSchema.optional().nullable(),
  recommendationId: uuidSchema.optional().nullable(),
  title: z.string().trim().min(3).max(180),
  description: z.string().trim().min(3).max(4000),
  mitigationPlan: z.string().trim().max(4000).optional().nullable(),
  estimatedExposurePkr: nonNegativeDecimalField.optional().default('0.0000'),
  ownerUserId: uuidSchema.optional().nullable()
});

const updateSupplyRiskSchema = z.object({
  severity: z.enum(SCM_RISK_SEVERITIES).optional(),
  status: z.enum(SCM_RISK_STATUSES).optional(),
  mitigationPlan: z.string().trim().max(4000).optional().nullable(),
  estimatedExposurePkr: nonNegativeDecimalField.optional()
});

const scanSupplyRisksSchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  leadTimeSpikeRatio: z.number().min(1.05).max(5).optional().default(1.3),
  minQualityPassRatePct: z.number().min(50).max(100).optional().default(90)
});

module.exports = {
  SCM_REPLENISHMENT_METHODS,
  SCM_POLICY_STATUSES,
  SCM_RUN_STATUSES,
  SCM_ACTION_TYPES,
  SCM_RECOMMENDATION_STATUSES,
  SCM_PRIORITIES,
  SCM_PERFORMANCE_TIERS,
  SCM_RISK_TYPES,
  SCM_RISK_SEVERITIES,
  SCM_RISK_STATUSES,
  createReplenishmentPolicySchema,
  updateReplenishmentPolicySchema,
  createReplenishmentRunSchema,
  decideReplenishmentRunSchema,
  convertRecommendationSchema,
  evaluateSupplierScorecardSchema,
  createSupplyRiskSchema,
  updateSupplyRiskSchema,
  scanSupplyRisksSchema
};
