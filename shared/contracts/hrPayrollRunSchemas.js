'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString } = require('./inventorySchemas');

const HR_PAYROLL_RUN_TYPES = Object.freeze([
  'REGULAR',
  'OFF_CYCLE',
  'TERMINATION_SETTLEMENT',
  'ADJUSTMENT'
]);

const HR_PAYROLL_RUN_STATUSES = Object.freeze([
  'DRAFT',
  'CALCULATED',
  'APPROVED',
  'POSTED',
  'PAID',
  'REVERSED',
  'REJECTED'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const nonNegativeMoneyField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Amount must be a non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const employeeRunAdjustmentSchema = z.object({
  employeeId: uuidSchema,
  bonusAmount: nonNegativeMoneyField.default('0.0000'),
  additionalDeduction: nonNegativeMoneyField.default('0.0000'),
  terminationSeveranceAmount: nonNegativeMoneyField.default('0.0000')
});

const createPayrollRunSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  payPeriodId: uuidSchema,
  salaryStructureId: uuidSchema.optional().nullable(),
  timesheetSnapshotId: uuidSchema.optional().nullable(),
  runType: z.enum(HR_PAYROLL_RUN_TYPES).default('REGULAR'),
  employeeIds: z.array(uuidSchema).min(1).max(500).optional(),
  adjustments: z.array(employeeRunAdjustmentSchema).max(500).optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const recalculatePayrollRunSchema = z.object({
  salaryStructureId: uuidSchema.optional().nullable(),
  timesheetSnapshotId: uuidSchema.optional().nullable(),
  adjustments: z.array(employeeRunAdjustmentSchema).max(500).optional(),
  expectedVersion: z.number().int().min(1).optional()
});

const decidePayrollRunSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

const postOrPayPayrollRunSchema = z.object({
  postingDate: isoDateSchema.optional(),
  bankGlAccountId: uuidSchema.optional().nullable(),
  memo: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const reversePayrollRunSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reason: z.string().trim().min(3).max(500),
  expectedVersion: z.number().int().min(1).optional()
});

module.exports = {
  HR_PAYROLL_RUN_TYPES,
  HR_PAYROLL_RUN_STATUSES,
  employeeRunAdjustmentSchema,
  createPayrollRunSchema,
  recalculatePayrollRunSchema,
  decidePayrollRunSchema,
  postOrPayPayrollRunSchema,
  reversePayrollRunSchema
};
