'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString, parsePositiveDecimalString } = require('./inventorySchemas');

const BOM_TYPES = Object.freeze(['STANDARD', 'PHANTOM', 'ENGINEERING', 'KIT']);
const BOM_HEADER_STATUSES = Object.freeze(['ACTIVE', 'ARCHIVED']);
const BOM_REVISION_STATUSES = Object.freeze(['DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'OBSOLETE']);
const BOM_ROUNDING_MODES = Object.freeze(['NONE', 'ROUND_4', 'HALF_UP', 'CEIL']);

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

const bomSubstituteInputSchema = z.object({
  substituteProductId: uuidSchema,
  uomId: uuidSchema.optional().nullable(),
  conversionRatio: z
    .union([z.string(), z.number()])
    .transform((v) => String(v))
    .default('1.000000'),
  priorityRank: z.number().int().min(1).max(100).default(1),
  notes: z.string().trim().max(500).optional().nullable()
});

const bomLineInputSchema = z.object({
  lineNumber: z.number().int().min(1).optional(),
  componentProductId: uuidSchema,
  uomId: uuidSchema.optional().nullable(),
  quantity: positiveDecimalField,
  scrapFactorPct: z.number().min(0).max(500).default(0),
  roundingMode: z.enum(BOM_ROUNDING_MODES).default('ROUND_4'),
  isPhantom: z.boolean().default(false),
  operationSeq: z.number().int().min(1).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  substitutes: z.array(bomSubstituteInputSchema).max(20).optional()
});

const createBomHeaderSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  bomCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase())
    .optional(),
  name: z.string().trim().min(2).max(160),
  productId: uuidSchema,
  uomId: uuidSchema.optional().nullable(),
  bomType: z.enum(BOM_TYPES).default('STANDARD'),
  baseQuantity: positiveDecimalField.default('1.0000'),
  routingId: uuidSchema.optional().nullable(),
  currencyCode: currencyCodeSchema.default('PKR'),
  isDefault: z.boolean().default(true),
  notes: z.string().trim().max(2000).optional().nullable(),
  revisionCode: z.string().trim().min(1).max(32).default('REV-01'),
  effectiveFrom: isoDateSchema.optional(),
  effectiveTo: isoDateSchema.optional().nullable(),
  yieldPct: z.number().positive().max(100).default(100),
  changeNotes: z.string().trim().max(1000).optional().nullable(),
  submitImmediately: z.boolean().default(false),
  lines: z.array(bomLineInputSchema).min(1).max(200),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const createBomRevisionSchema = z.object({
  revisionCode: z.string().trim().min(1).max(32).optional(),
  effectiveFrom: isoDateSchema.optional(),
  effectiveTo: isoDateSchema.optional().nullable(),
  yieldPct: z.number().positive().max(100).default(100),
  changeNotes: z.string().trim().max(1000).optional().nullable(),
  submitImmediately: z.boolean().default(false),
  lines: z.array(bomLineInputSchema).min(1).max(200),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const updateBomRevisionSchema = z.object({
  effectiveFrom: isoDateSchema.optional(),
  effectiveTo: isoDateSchema.optional().nullable(),
  yieldPct: z.number().positive().max(100).optional(),
  changeNotes: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(bomLineInputSchema).min(1).max(200),
  expectedVersion: z.number().int().min(1).optional()
});

const decideBomRevisionSchema = z.object({
  decision: z.enum(['APPROVE_AND_ACTIVATE', 'REJECT', 'OBSOLETE']),
  reason: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const explodeBomSchema = z.object({
  quantity: positiveDecimalField.default('1.0000'),
  effectiveDate: isoDateSchema.optional(),
  locationId: uuidSchema.optional().nullable(),
  includeInactiveSubAssemblies: z.boolean().default(false)
});

// Keep reference imported cleanly for future non-negative tolerances if needed
void parseNonNegativeDecimalString;

module.exports = {
  BOM_TYPES,
  BOM_HEADER_STATUSES,
  BOM_REVISION_STATUSES,
  BOM_ROUNDING_MODES,
  bomSubstituteInputSchema,
  bomLineInputSchema,
  createBomHeaderSchema,
  createBomRevisionSchema,
  updateBomRevisionSchema,
  decideBomRevisionSchema,
  explodeBomSchema
};
