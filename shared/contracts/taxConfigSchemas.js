'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString } = require('./inventorySchemas');

const TAX_FILING_FREQUENCIES = Object.freeze(['MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL']);

const TAX_CATEGORIES = Object.freeze([
  'GST_VAT',
  'SALES_TAX',
  'WITHHOLDING',
  'EXCISE',
  'CUSTOMS',
  'SURCHARGE',
  'ZERO_RATED',
  'EXEMPT'
]);

const TAX_SCOPES = Object.freeze(['SALES', 'PURCHASE', 'BOTH', 'WITHHOLDING']);
const TAX_GROUP_SCOPES = Object.freeze(['SALES', 'PURCHASE', 'BOTH']);
const TAX_ROUNDING_MODES = Object.freeze(['HALF_UP', 'HALF_EVEN', 'CEIL', 'FLOOR']);
const TAX_RATE_STATUSES = Object.freeze(['ACTIVE', 'SUPERSEDED', 'ARCHIVED']);
const TAX_APPLY_ON_MODES = Object.freeze(['BASE', 'COMPOUND_ON_PREVIOUS']);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const currencyCodeSchema = z.string().trim().toUpperCase().length(3);

const taxRatePercentField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null || Number(parsed) > 100) {
    ctx.addIssue({
      code: 'custom',
      message: 'Rate percent must be between 0 and 100 with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const createTaxJurisdictionSchema = z.object({
  jurisdictionCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  countryCode: z.string().trim().toUpperCase().length(2),
  regionCode: z.string().trim().max(48).optional().nullable(),
  authorityName: z.string().trim().max(160).optional().nullable(),
  filingFrequency: z.enum(TAX_FILING_FREQUENCIES).default('MONTHLY'),
  currencyCode: currencyCodeSchema.default('PKR'),
  isActive: z.boolean().default(true)
});

const updateTaxJurisdictionSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  regionCode: z.string().trim().max(48).optional().nullable(),
  authorityName: z.string().trim().max(160).optional().nullable(),
  filingFrequency: z.enum(TAX_FILING_FREQUENCIES).optional(),
  currencyCode: currencyCodeSchema.optional(),
  isActive: z.boolean().optional(),
  expectedVersion: z.number().int().min(1).optional()
});

const createTaxCodeSchema = z.object({
  jurisdictionId: uuidSchema.optional().nullable(),
  taxProfileId: uuidSchema.optional().nullable(),
  taxCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  taxCategory: z.enum(TAX_CATEGORIES).default('GST_VAT'),
  scopeType: z.enum(TAX_SCOPES).default('BOTH'),
  outputTaxAccountId: uuidSchema.optional().nullable(),
  inputTaxAccountId: uuidSchema.optional().nullable(),
  withholdingAccountId: uuidSchema.optional().nullable(),
  roundingMode: z.enum(TAX_ROUNDING_MODES).default('HALF_UP'),
  roundingPrecision: z.number().int().min(0).max(4).default(2),
  isRecoverable: z.boolean().default(true),
  isCompound: z.boolean().default(false),
  isActive: z.boolean().default(true),
  description: z.string().trim().max(2000).optional().nullable(),
  initialRate: z
    .object({
      ratePercent: taxRatePercentField,
      effectiveFrom: isoDateSchema,
      effectiveTo: isoDateSchema.optional().nullable(),
      isInclusive: z.boolean().default(false),
      notes: z.string().trim().max(1000).optional().nullable()
    })
    .optional()
});

const updateTaxCodeSchema = z.object({
  jurisdictionId: uuidSchema.optional().nullable(),
  taxProfileId: uuidSchema.optional().nullable(),
  name: z.string().trim().min(2).max(160).optional(),
  taxCategory: z.enum(TAX_CATEGORIES).optional(),
  scopeType: z.enum(TAX_SCOPES).optional(),
  outputTaxAccountId: uuidSchema.optional().nullable(),
  inputTaxAccountId: uuidSchema.optional().nullable(),
  withholdingAccountId: uuidSchema.optional().nullable(),
  roundingMode: z.enum(TAX_ROUNDING_MODES).optional(),
  roundingPrecision: z.number().int().min(0).max(4).optional(),
  isRecoverable: z.boolean().optional(),
  isCompound: z.boolean().optional(),
  isActive: z.boolean().optional(),
  description: z.string().trim().max(2000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

const createTaxRateVersionSchema = z
  .object({
    ratePercent: taxRatePercentField,
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.optional().nullable(),
    isInclusive: z.boolean().default(false),
    notes: z.string().trim().max(1000).optional().nullable()
  })
  .refine(
    (data) => !data.effectiveTo || data.effectiveTo >= data.effectiveFrom,
    'effectiveTo must be on or after effectiveFrom.'
  );

const taxGroupItemInputSchema = z.object({
  taxCodeId: uuidSchema,
  sequenceNo: z.number().int().min(1).max(100),
  applyOn: z.enum(TAX_APPLY_ON_MODES).default('BASE'),
  isActive: z.boolean().default(true)
});

const createTaxGroupSchema = z.object({
  groupCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  scopeType: z.enum(TAX_GROUP_SCOPES).default('BOTH'),
  isActive: z.boolean().default(true),
  description: z.string().trim().max(2000).optional().nullable(),
  items: z.array(taxGroupItemInputSchema).min(1).max(20)
});

const updateTaxGroupSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  scopeType: z.enum(TAX_GROUP_SCOPES).optional(),
  isActive: z.boolean().optional(),
  description: z.string().trim().max(2000).optional().nullable(),
  items: z.array(taxGroupItemInputSchema).min(1).max(20).optional(),
  expectedVersion: z.number().int().min(1).optional()
});

module.exports = {
  TAX_FILING_FREQUENCIES,
  TAX_CATEGORIES,
  TAX_SCOPES,
  TAX_GROUP_SCOPES,
  TAX_ROUNDING_MODES,
  TAX_RATE_STATUSES,
  TAX_APPLY_ON_MODES,
  createTaxJurisdictionSchema,
  updateTaxJurisdictionSchema,
  createTaxCodeSchema,
  updateTaxCodeSchema,
  createTaxRateVersionSchema,
  taxGroupItemInputSchema,
  createTaxGroupSchema,
  updateTaxGroupSchema
};
