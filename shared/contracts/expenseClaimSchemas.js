'use strict';

const { z } = require('zod');
const {
  uuidSchema,
  isoDateSchema,
  positiveDecimalField,
  nonNegativeDecimalField
} = require('./expenseSetupSchemas');

const EXPENSE_CLAIM_TYPES = Object.freeze([
  'EMPLOYEE_REIMBURSEMENT',
  'CORPORATE_EXPENSE',
  'MILEAGE',
  'ADVANCE_SETTLEMENT'
]);

const EXPENSE_CLAIM_STATUSES = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'RETURNED',
  'REJECTED',
  'APPROVED',
  'POSTED',
  'REIMBURSED',
  'REVERSED'
]);

const exchangeRateField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) {
    ctx.addIssue({ code: 'custom', message: 'Exchange rate must be a positive number.' });
    return z.NEVER;
  }
  return num.toFixed(8);
});

const expenseClaimLineInputSchema = z.object({
  expenseDate: isoDateSchema,
  categoryId: uuidSchema,
  costCenterId: uuidSchema.optional().nullable(),
  glAccountId: uuidSchema.optional().nullable(),
  description: z.string().trim().min(2).max(400),
  merchantName: z.string().trim().max(160).optional().nullable(),
  isMileage: z.boolean().optional().default(false),
  quantity: positiveDecimalField.optional().default('1.0000'),
  unitPrice: nonNegativeDecimalField.optional(),
  taxRatePct: z.coerce.number().min(0).max(100).optional(),
  taxAmount: nonNegativeDecimalField.optional(),
  receiptDocumentId: uuidSchema.optional().nullable(),
  receiptReference: z.string().trim().max(160).optional().nullable(),
  projectCode: z.string().trim().max(64).optional().nullable()
});

const createExpenseClaimSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  costCenterId: uuidSchema.optional().nullable(),
  advanceId: uuidSchema.optional().nullable(),
  requesterUserId: uuidSchema.optional().nullable(),
  claimType: z.enum(EXPENSE_CLAIM_TYPES).optional().default('EMPLOYEE_REIMBURSEMENT'),
  claimDate: isoDateSchema,
  title: z.string().trim().min(2).max(200),
  projectCode: z.string().trim().max(64).optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: exchangeRateField.optional(),
  advanceAppliedAmount: nonNegativeDecimalField.optional().default('0.0000'),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(expenseClaimLineInputSchema).min(1).max(200),
  submitImmediately: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const updateExpenseClaimSchema = z.object({
  costCenterId: uuidSchema.optional().nullable(),
  advanceId: uuidSchema.optional().nullable(),
  claimDate: isoDateSchema.optional(),
  title: z.string().trim().min(2).max(200).optional(),
  projectCode: z.string().trim().max(64).optional().nullable(),
  advanceAppliedAmount: nonNegativeDecimalField.optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(expenseClaimLineInputSchema).min(1).max(200).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const submitExpenseClaimSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const decideExpenseClaimSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'RETURN']),
  reason: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const recallResubmitExpenseClaimSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const postExpenseClaimSchema = z.object({
  postingDate: isoDateSchema.optional(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseExpenseClaimSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const expenseClaimListQuerySchema = z.object({
  status: z.enum(EXPENSE_CLAIM_STATUSES).optional(),
  claimType: z.enum(EXPENSE_CLAIM_TYPES).optional(),
  costCenterId: uuidSchema.optional(),
  requesterUserId: uuidSchema.optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  EXPENSE_CLAIM_TYPES,
  EXPENSE_CLAIM_STATUSES,
  exchangeRateField,
  expenseClaimLineInputSchema,
  createExpenseClaimSchema,
  updateExpenseClaimSchema,
  submitExpenseClaimSchema,
  decideExpenseClaimSchema,
  recallResubmitExpenseClaimSchema,
  postExpenseClaimSchema,
  reverseExpenseClaimSchema,
  expenseClaimListQuerySchema
};
