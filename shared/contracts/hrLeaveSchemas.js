'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString, parsePositiveDecimalString } = require('./inventorySchemas');

const HR_LEAVE_REQUEST_STATUSES = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'REJECTED',
  'CANCELLED'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const nonNegativeDaysField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Days must be a non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const positiveDaysField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Days must be strictly positive with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const createLeaveTypeSchema = z.object({
  leaveCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  isPaid: z.boolean().default(true),
  accrualDaysPerYear: nonNegativeDaysField.default('0.0000'),
  maxCarryoverDays: nonNegativeDaysField.default('0.0000'),
  requiresApproval: z.boolean().default(true),
  allowNegativeBalance: z.boolean().default(false),
  isActive: z.boolean().default(true)
});

const allocateLeaveBalanceSchema = z.object({
  employeeId: uuidSchema,
  leaveTypeId: uuidSchema,
  leaveYear: z.number().int().min(2000).max(2100),
  allocatedDays: nonNegativeDaysField,
  carriedOverDays: nonNegativeDaysField.default('0.0000')
});

const createLeaveRequestSchema = z
  .object({
    employeeId: uuidSchema,
    leaveTypeId: uuidSchema,
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    totalDays: positiveDaysField.optional(),
    isHalfDay: z.boolean().default(false),
    reason: z.string().trim().min(3).max(2000),
    documentId: uuidSchema.optional().nullable(),
    submitImmediately: z.boolean().default(true),
    idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
  })
  .refine((d) => d.endDate >= d.startDate, 'endDate must be on or after startDate.');

const decideLeaveRequestSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'CANCEL']),
  reason: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

module.exports = {
  HR_LEAVE_REQUEST_STATUSES,
  createLeaveTypeSchema,
  allocateLeaveBalanceSchema,
  createLeaveRequestSchema,
  decideLeaveRequestSchema
};
