'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString, parsePositiveDecimalString } = require('./inventorySchemas');

const HR_PAYROLL_COMPONENT_TYPES = Object.freeze([
  'EARNING',
  'ALLOWANCE',
  'BONUS',
  'OVERTIME',
  'DEDUCTION',
  'TAX'
]);

const HR_PAYROLL_CALC_METHODS = Object.freeze([
  'FIXED_AMOUNT',
  'PERCENT_OF_BASE',
  'PERCENT_OF_GROSS',
  'OVERTIME_MULTIPLIER'
]);

const HR_PAYROLL_FREQUENCIES = Object.freeze(['MONTHLY', 'BIWEEKLY', 'WEEKLY']);
const HR_PAYROLL_ROUNDING_MODES = Object.freeze(['HALF_UP', 'HALF_EVEN']);
const HR_LOAN_STATUSES = Object.freeze(['ACTIVE', 'SETTLED', 'CANCELLED']);
const HR_PAY_PERIOD_STATUSES = Object.freeze(['OPEN', 'PROCESSING', 'CLOSED']);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const currencyCodeSchema = z.string().trim().toUpperCase().length(3);

const nonNegativeMoneyField = z.union([z.string(), z.number()]).transform((val, ctx) => {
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

const positiveMoneyField = z.union([z.string(), z.number()]).transform((val, ctx) => {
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

const upsertPayrollControlSettingsSchema = z.object({
  currencyCode: currencyCodeSchema.default('PKR'),
  payrollExpenseAccountId: uuidSchema,
  payrollPayableAccountId: uuidSchema,
  taxWithheldAccountId: uuidSchema.optional().nullable(),
  deductionPayableAccountId: uuidSchema.optional().nullable(),
  loanReceivableAccountId: uuidSchema.optional().nullable(),
  disbursementBankGlAccountId: uuidSchema.optional().nullable(),
  workingDaysPerMonth: z.number().int().min(1).max(31).default(26),
  hoursPerDay: z.number().positive().max(24).default(8),
  roundingMode: z.enum(HR_PAYROLL_ROUNDING_MODES).default('HALF_UP'),
  expectedVersion: z.number().int().min(1).optional()
});

const createPayrollComponentSchema = z.object({
  componentCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  componentType: z.enum(HR_PAYROLL_COMPONENT_TYPES),
  calculationMethod: z.enum(HR_PAYROLL_CALC_METHODS),
  defaultValue: nonNegativeMoneyField,
  isTaxable: z.boolean().default(true),
  isActive: z.boolean().default(true)
});

const salaryStructureItemInputSchema = z.object({
  componentId: uuidSchema,
  sequenceNo: z.number().int().min(1).max(100),
  overrideValue: nonNegativeMoneyField.optional().nullable(),
  isActive: z.boolean().default(true)
});

const createSalaryStructureSchema = z.object({
  structureCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  payFrequency: z.enum(HR_PAYROLL_FREQUENCIES).default('MONTHLY'),
  currencyCode: currencyCodeSchema.default('PKR'),
  isActive: z.boolean().default(true),
  description: z.string().trim().max(2000).optional().nullable(),
  items: z.array(salaryStructureItemInputSchema).max(50).default([])
});

const createEmployeeLoanSchema = z.object({
  employeeId: uuidSchema,
  currencyCode: currencyCodeSchema.default('PKR'),
  principalAmount: positiveMoneyField,
  installmentAmount: positiveMoneyField,
  startDate: isoDateSchema,
  reason: z.string().trim().max(1000).optional().nullable()
});

const createPayPeriodSchema = z
  .object({
    periodCode: z
      .string()
      .trim()
      .min(2)
      .max(48)
      .transform((v) => v.toUpperCase()),
    name: z.string().trim().min(2).max(160),
    payFrequency: z.enum(HR_PAYROLL_FREQUENCIES).default('MONTHLY'),
    periodStart: isoDateSchema,
    periodEnd: isoDateSchema,
    payDate: isoDateSchema,
    timesheetSnapshotId: uuidSchema.optional().nullable()
  })
  .refine((d) => d.periodEnd >= d.periodStart, 'periodEnd must be on or after periodStart.')
  .refine((d) => d.payDate >= d.periodStart, 'payDate must be on or after periodStart.');

module.exports = {
  HR_PAYROLL_COMPONENT_TYPES,
  HR_PAYROLL_CALC_METHODS,
  HR_PAYROLL_FREQUENCIES,
  HR_PAYROLL_ROUNDING_MODES,
  HR_LOAN_STATUSES,
  HR_PAY_PERIOD_STATUSES,
  upsertPayrollControlSettingsSchema,
  createPayrollComponentSchema,
  salaryStructureItemInputSchema,
  createSalaryStructureSchema,
  createEmployeeLoanSchema,
  createPayPeriodSchema
};
