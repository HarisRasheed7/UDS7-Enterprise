'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString } = require('./inventorySchemas');
const { HR_EMPLOYMENT_STATUSES } = require('./hrDirectorySchemas');

const HR_CONTRACT_TYPES = Object.freeze([
  'PERMANENT',
  'FIXED_TERM',
  'PROBATION',
  'CONSULTANCY',
  'INTERNSHIP'
]);

const HR_PAY_FREQUENCIES = Object.freeze(['MONTHLY', 'BIWEEKLY', 'WEEKLY', 'HOURLY']);

const HR_LIFECYCLE_EVENT_TYPES = Object.freeze([
  'HIRE',
  'PROBATION_CONFIRM',
  'TRANSFER',
  'PROMOTION',
  'COMPENSATION_CHANGE',
  'LEAVE_STATUS',
  'SUSPENSION',
  'TERMINATION',
  'REHIRE'
]);

const HR_LIFECYCLE_STATUSES = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'APPLIED',
  'REJECTED'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const currencyCodeSchema = z.string().trim().toUpperCase().length(3);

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

const createEmployeeContractSchema = z
  .object({
    contractNumber: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .transform((v) => v.toUpperCase())
      .optional(),
    contractType: z.enum(HR_CONTRACT_TYPES).default('PERMANENT'),
    currencyCode: currencyCodeSchema.default('PKR'),
    baseSalary: nonNegativeMoneyField,
    allowancesAmount: nonNegativeMoneyField.default('0.0000'),
    payFrequency: z.enum(HR_PAY_FREQUENCIES).default('MONTHLY'),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.optional().nullable(),
    notes: z.string().trim().max(1000).optional().nullable()
  })
  .refine(
    (d) => !d.effectiveTo || d.effectiveTo >= d.effectiveFrom,
    'effectiveTo must be on or after effectiveFrom.'
  );

const createLifecycleEventSchema = z.object({
  eventType: z.enum(HR_LIFECYCLE_EVENT_TYPES),
  effectiveDate: isoDateSchema,
  targetDepartmentId: uuidSchema.optional().nullable(),
  targetPositionId: uuidSchema.optional().nullable(),
  targetManagerEmployeeId: uuidSchema.optional().nullable(),
  targetEmploymentStatus: z
    .enum(HR_EMPLOYMENT_STATUSES.filter((s) => s !== 'ARCHIVED'))
    .optional()
    .nullable(),
  newBaseSalary: nonNegativeMoneyField.optional().nullable(),
  newAllowancesAmount: nonNegativeMoneyField.optional().nullable(),
  currencyCode: currencyCodeSchema.default('PKR'),
  reason: z.string().trim().min(3).max(2000),
  submitImmediately: z.boolean().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const decideLifecycleEventSchema = z.object({
  decision: z.enum(['APPROVE_AND_APPLY', 'REJECT']),
  reason: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

module.exports = {
  HR_CONTRACT_TYPES,
  HR_PAY_FREQUENCIES,
  HR_LIFECYCLE_EVENT_TYPES,
  HR_LIFECYCLE_STATUSES,
  createEmployeeContractSchema,
  createLifecycleEventSchema,
  decideLifecycleEventSchema
};
