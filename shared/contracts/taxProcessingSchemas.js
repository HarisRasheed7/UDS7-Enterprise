'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const TAX_EXEMPTION_PARTY_TYPES = Object.freeze(['CUSTOMER', 'SUPPLIER', 'PRODUCT', 'TRANSACTION']);
const TAX_EXEMPTION_STATUSES = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'REVOKED',
  'EXPIRED'
]);
const TAX_DIRECTIONS = Object.freeze([
  'OUTPUT_SALE',
  'INPUT_PURCHASE',
  'WITHHOLDING',
  'ADJUSTMENT'
]);
const TAX_TX_PARTY_TYPES = Object.freeze(['CUSTOMER', 'SUPPLIER', 'INTERNAL']);
const TAX_TX_STATUSES = Object.freeze(['CALCULATED', 'POSTED', 'REVERSED']);
const TAX_SOURCE_MODULES = Object.freeze([
  'TAX',
  'AR',
  'AP',
  'SALES',
  'PURCHASING',
  'POS',
  'EXPENSES'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const currencyCodeSchema = z.string().trim().toUpperCase().length(3);

const positiveAmountField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Amount must be a strictly positive decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const exemptionPctField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    ctx.addIssue({
      code: 'custom',
      message: 'Exemption rate percentage must be between 0 and 100.'
    });
    return z.NEVER;
  }
  return num.toFixed(2);
});

const exchangeRateField = z
  .union([z.string(), z.number()])
  .default('1')
  .transform((val, ctx) => {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) {
      ctx.addIssue({ code: 'custom', message: 'Exchange rate must be strictly positive.' });
      return z.NEVER;
    }
    return num.toFixed(8);
  });

const createTaxExemptionSchema = z
  .object({
    certificateNumber: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .transform((v) => v.toUpperCase()),
    partyType: z.enum(TAX_EXEMPTION_PARTY_TYPES),
    customerId: uuidSchema.optional().nullable(),
    supplierId: uuidSchema.optional().nullable(),
    productId: uuidSchema.optional().nullable(),
    taxCodeId: uuidSchema.optional().nullable(),
    exemptionRatePct: exemptionPctField.default('100.00'),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.optional().nullable(),
    documentId: uuidSchema.optional().nullable(),
    reason: z.string().trim().min(3).max(2000),
    submitImmediately: z.boolean().default(false)
  })
  .refine(
    (d) => !d.effectiveTo || d.effectiveTo >= d.effectiveFrom,
    'effectiveTo must be on or after effectiveFrom.'
  );

const decideTaxExemptionSchema = z.object({
  decision: z.enum(['APPROVE', 'REVOKE']),
  reason: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

const calculateTaxLineInputSchema = z.object({
  taxCodeId: uuidSchema.optional(),
  taxGroupId: uuidSchema.optional(),
  productId: uuidSchema.optional().nullable(),
  baseAmount: positiveAmountField,
  isInclusiveOverride: z.boolean().optional().nullable(),
  exemptionId: uuidSchema.optional().nullable()
});

const calculateTaxRequestSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  transactionDate: isoDateSchema,
  direction: z.enum(TAX_DIRECTIONS).default('OUTPUT_SALE'),
  partyType: z.enum(TAX_TX_PARTY_TYPES).optional().nullable(),
  partyId: uuidSchema.optional().nullable(),
  jurisdictionId: uuidSchema.optional().nullable(),
  taxGroupId: uuidSchema.optional().nullable(),
  taxCodeId: uuidSchema.optional().nullable(),
  baseAmount: positiveAmountField.optional(),
  lines: z.array(calculateTaxLineInputSchema).min(1).max(100).optional(),
  currencyCode: currencyCodeSchema.default('PKR'),
  functionalCurrency: currencyCodeSchema.default('PKR'),
  exchangeRate: exchangeRateField,
  exemptionId: uuidSchema.optional().nullable(),
  sourceModule: z.enum(TAX_SOURCE_MODULES).default('TAX'),
  sourceDocumentType: z.string().trim().min(2).max(48).default('TAX_INVOICE'),
  sourceDocumentId: uuidSchema.optional().nullable(),
  sourceDocumentNumber: z.string().trim().max(64).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  persistTransaction: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const postTaxTransactionSchema = z.object({
  offsetAccountId: uuidSchema,
  postingDate: isoDateSchema.optional(),
  memo: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const reverseTaxTransactionSchema = z.object({
  reversalDate: isoDateSchema.optional(),
  reason: z.string().trim().min(3).max(500),
  expectedVersion: z.number().int().min(1).optional()
});

const taxSummaryReportQuerySchema = z.object({
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  jurisdictionId: uuidSchema.optional(),
  companyId: uuidSchema.optional(),
  direction: z.enum(TAX_DIRECTIONS).optional(),
  status: z.enum(TAX_TX_STATUSES).optional(),
  includeUnposted: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .optional()
});

module.exports = {
  TAX_EXEMPTION_PARTY_TYPES,
  TAX_EXEMPTION_STATUSES,
  TAX_DIRECTIONS,
  TAX_TX_PARTY_TYPES,
  TAX_TX_STATUSES,
  TAX_SOURCE_MODULES,
  createTaxExemptionSchema,
  decideTaxExemptionSchema,
  calculateTaxLineInputSchema,
  calculateTaxRequestSchema,
  postTaxTransactionSchema,
  reverseTaxTransactionSchema,
  taxSummaryReportQuerySchema
};
