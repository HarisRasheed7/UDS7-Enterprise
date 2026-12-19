'use strict';

const { z } = require('zod');
const { uuidSchema, isoDateSchema, positiveDecimalField } = require('./expenseSetupSchemas');
const { exchangeRateField } = require('./expenseClaimSchemas');

const EXPENSE_REIMBURSEMENT_METHODS = Object.freeze([
  'BANK_TRANSFER',
  'CASH',
  'CHEQUE',
  'PETTY_CASH',
  'CORPORATE_CARD_CLEARING'
]);

const EXPENSE_ADVANCE_STATUSES = Object.freeze([
  'DRAFT',
  'APPROVED',
  'DISBURSED',
  'PARTIALLY_SETTLED',
  'SETTLED',
  'REVERSED'
]);

const createExpenseAdvanceSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  costCenterId: uuidSchema.optional().nullable(),
  requesterUserId: uuidSchema.optional().nullable(),
  advanceDate: isoDateSchema,
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: exchangeRateField.optional(),
  amount: positiveDecimalField,
  purpose: z.string().trim().min(3).max(500),
  bankAccountId: uuidSchema.optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseExpenseAdvanceSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createExpenseReimbursementSchema = z.object({
  claimId: uuidSchema,
  paymentDate: isoDateSchema,
  paymentMethod: z.enum(EXPENSE_REIMBURSEMENT_METHODS).optional().default('BANK_TRANSFER'),
  bankAccountId: uuidSchema.optional().nullable(),
  referenceNumber: z.string().trim().max(128).optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  functionalCurrency: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: exchangeRateField.optional(),
  amount: positiveDecimalField.optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const reverseExpenseReimbursementSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reversalReason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const expenseListPaginationSchema = z.object({
  status: z.string().trim().max(32).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  EXPENSE_REIMBURSEMENT_METHODS,
  EXPENSE_ADVANCE_STATUSES,
  createExpenseAdvanceSchema,
  reverseExpenseAdvanceSchema,
  createExpenseReimbursementSchema,
  reverseExpenseReimbursementSchema,
  expenseListPaginationSchema
};
