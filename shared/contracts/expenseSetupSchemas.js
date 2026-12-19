'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');

const EXPENSE_CATEGORY_TYPES = Object.freeze([
  'TRAVEL',
  'MEALS',
  'LODGING',
  'MILEAGE',
  'OFFICE_SUPPLIES',
  'UTILITIES',
  'SOFTWARE',
  'CORPORATE_CARD',
  'OTHER'
]);

const EXPENSE_COST_CENTER_TYPES = Object.freeze(['COST_CENTER', 'PROJECT', 'DEPARTMENT']);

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

const upsertExpenseControlSettingsSchema = z.object({
  expenseClearingAccountId: uuidSchema,
  defaultExpenseAccountId: uuidSchema,
  taxReceivableAccountId: uuidSchema.optional().nullable(),
  advancesAccountId: uuidSchema.optional().nullable(),
  cashClearingAccountId: uuidSchema,
  defaultCurrency: z.string().trim().length(3).toUpperCase().optional().default('PKR'),
  requireReceiptAbove: nonNegativeDecimalField.optional().default('1000.0000'),
  autoPostGl: z.boolean().optional().default(true),
  blockOverLimit: z.boolean().optional().default(true),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createExpenseCostCenterSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  code: z.string().trim().min(2).max(48),
  name: z.string().trim().min(2).max(160),
  costCenterType: z.enum(EXPENSE_COST_CENTER_TYPES).optional().default('COST_CENTER'),
  projectCode: z.string().trim().max(64).optional().nullable(),
  budgetLimit: nonNegativeDecimalField.optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('PKR')
});

const updateExpenseCostCenterSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  projectCode: z.string().trim().max(64).optional().nullable(),
  budgetLimit: nonNegativeDecimalField.optional().nullable(),
  isActive: z.boolean().optional(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createExpenseCategorySchema = z.object({
  code: z.string().trim().min(2).max(48),
  name: z.string().trim().min(2).max(160),
  categoryType: z.enum(EXPENSE_CATEGORY_TYPES).optional().default('OTHER'),
  glAccountId: uuidSchema,
  maxAmountPerItem: nonNegativeDecimalField.optional().nullable(),
  maxMonthlyAmount: nonNegativeDecimalField.optional().nullable(),
  requiresReceipt: z.boolean().optional().default(true),
  mileageRatePerKm: nonNegativeDecimalField.optional().nullable(),
  defaultTaxRatePct: z.coerce.number().min(0).max(100).optional().default(0),
  description: z.string().trim().max(500).optional().nullable()
});

const updateExpenseCategorySchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  glAccountId: uuidSchema.optional(),
  maxAmountPerItem: nonNegativeDecimalField.optional().nullable(),
  maxMonthlyAmount: nonNegativeDecimalField.optional().nullable(),
  requiresReceipt: z.boolean().optional(),
  mileageRatePerKm: nonNegativeDecimalField.optional().nullable(),
  defaultTaxRatePct: z.coerce.number().min(0).max(100).optional(),
  isActive: z.boolean().optional(),
  description: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

module.exports = {
  EXPENSE_CATEGORY_TYPES,
  EXPENSE_COST_CENTER_TYPES,
  uuidSchema,
  isoDateSchema,
  positiveDecimalField,
  nonNegativeDecimalField,
  upsertExpenseControlSettingsSchema,
  createExpenseCostCenterSchema,
  updateExpenseCostCenterSchema,
  createExpenseCategorySchema,
  updateExpenseCategorySchema
};
