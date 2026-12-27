'use strict';

const { z } = require('zod');
const { parseNonNegativeDecimalString, parsePositiveDecimalString } = require('./inventorySchemas');

const MFG_WORK_CENTER_TYPES = Object.freeze([
  'ASSEMBLY',
  'MACHINING',
  'PACKAGING',
  'FINISHING',
  'QUALITY_LAB',
  'SUBCONTRACTING'
]);
const MFG_WORK_CENTER_STATUSES = Object.freeze(['ACTIVE', 'MAINTENANCE', 'INACTIVE']);
const MFG_ROUTING_STATUSES = Object.freeze(['ACTIVE', 'DRAFT', 'OBSOLETE']);
const MFG_ORDER_PRIORITIES = Object.freeze(['LOW', 'NORMAL', 'HIGH', 'URGENT']);
const MFG_ORDER_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'RELEASED',
  'IN_PROGRESS',
  'COMPLETED',
  'CLOSED',
  'CANCELLED'
]);
const MFG_OUTPUT_TYPES = Object.freeze(['FINISHED_GOOD', 'BY_PRODUCT', 'SCRAP']);
const MFG_MRP_SUGGESTION_TYPES = Object.freeze([
  'PURCHASE_SUGGESTION',
  'PRODUCTION_SUGGESTION',
  'SHORTAGE_ALERT'
]);
const MFG_MRP_SUGGESTION_STATUSES = Object.freeze(['OPEN', 'CONVERTED', 'DISMISSED']);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const currencyCodeSchema = z.string().trim().toUpperCase().length(3);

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

const upsertMfgControlSettingsSchema = z.object({
  defaultCurrency: currencyCodeSchema.default('PKR'),
  rawMaterialAccountId: uuidSchema,
  wipAccountId: uuidSchema,
  finishedGoodsAccountId: uuidSchema,
  overheadAbsorptionAccountId: uuidSchema.optional().nullable(),
  scrapVarianceAccountId: uuidSchema.optional().nullable(),
  requireApprovalBeforeRelease: z.boolean().default(true),
  autoReserveOnRelease: z.boolean().default(true),
  autoPostGl: z.boolean().default(true),
  defaultPlanningHorizonDays: z.number().int().min(1).max(365).default(30),
  expectedVersion: z.number().int().min(1).optional()
});

const createWorkCenterSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  warehouseId: uuidSchema.optional().nullable(),
  locationId: uuidSchema.optional().nullable(),
  workCenterCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  workCenterType: z.enum(MFG_WORK_CENTER_TYPES).default('ASSEMBLY'),
  capacityUnits: positiveDecimalField.default('1.0000'),
  shiftHoursPerDay: z.number().positive().max(24).default(8),
  currencyCode: currencyCodeSchema.default('PKR'),
  hourlyRate: nonNegativeDecimalField.default('0.0000'),
  setupMinutesDefault: z.number().int().min(0).max(10080).default(0),
  status: z.enum(MFG_WORK_CENTER_STATUSES).default('ACTIVE'),
  notes: z.string().trim().max(1000).optional().nullable()
});

const routingOperationInputSchema = z.object({
  operationSeq: z.number().int().min(1),
  operationName: z.string().trim().min(2).max(160),
  workCenterId: uuidSchema,
  setupMinutes: z.number().int().min(0).max(10080).default(0),
  runMinutesPerUnit: nonNegativeDecimalField.default('1.0000'),
  scrapAllowancePct: z.number().min(0).max(100).default(0),
  instructions: z.string().trim().max(1000).optional().nullable()
});

const createRoutingSchema = z.object({
  routingCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  productId: uuidSchema,
  uomId: uuidSchema.optional().nullable(),
  revisionTag: z.string().trim().min(1).max(24).default('R1'),
  isDefault: z.boolean().default(true),
  status: z.enum(MFG_ROUTING_STATUSES).default('ACTIVE'),
  notes: z.string().trim().max(1000).optional().nullable(),
  operations: z.array(routingOperationInputSchema).min(1).max(50)
});

const orderMaterialInputSchema = z.object({
  componentProductId: uuidSchema,
  uomId: uuidSchema.optional().nullable(),
  plannedQty: positiveDecimalField,
  notes: z.string().trim().max(500).optional().nullable()
});

const createProductionOrderSchema = z
  .object({
    companyId: uuidSchema.optional().nullable(),
    branchId: uuidSchema.optional().nullable(),
    productId: uuidSchema,
    routingId: uuidSchema.optional().nullable(),
    bomHeaderId: uuidSchema.optional().nullable(),
    bomRevisionId: uuidSchema.optional().nullable(),
    sourceWarehouseId: uuidSchema.optional().nullable(),
    sourceLocationId: uuidSchema,
    destinationWarehouseId: uuidSchema.optional().nullable(),
    destinationLocationId: uuidSchema,
    uomId: uuidSchema.optional().nullable(),
    plannedQty: positiveDecimalField,
    priority: z.enum(MFG_ORDER_PRIORITIES).default('NORMAL'),
    plannedStartDate: isoDateSchema.optional().nullable(),
    plannedEndDate: isoDateSchema.optional().nullable(),
    currencyCode: currencyCodeSchema.default('PKR'),
    materials: z.array(orderMaterialInputSchema).min(1).max(100).optional(),
    notes: z.string().trim().max(2000).optional().nullable(),
    submitImmediately: z.boolean().default(false),
    idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
  })
  .refine(
    (data) =>
      (Array.isArray(data.materials) && data.materials.length > 0) ||
      Boolean(data.bomRevisionId) ||
      Boolean(data.bomHeaderId),
    {
      message: 'Either materials list or a BOM header/revision must be provided.'
    }
  );

const decideProductionOrderSchema = z.object({
  decision: z.enum(['APPROVE_AND_RELEASE', 'REJECT']),
  reason: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const substituteMaterialLineSchema = z.object({
  substitutionProductId: uuidSchema,
  reason: z.string().trim().min(3).max(500),
  expectedVersion: z.number().int().min(1).optional()
});

const issueMaterialsSchema = z.object({
  effectiveAt: z.string().optional().nullable(),
  postingDate: isoDateSchema.optional(),
  lines: z
    .array(
      z.object({
        materialLineId: uuidSchema,
        quantity: positiveDecimalField,
        batchNumber: z.string().trim().max(120).optional().nullable()
      })
    )
    .min(1)
    .max(100),
  notes: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const completeOrderOperationSchema = z.object({
  actualMinutes: positiveDecimalField,
  processedQty: nonNegativeDecimalField.default('0.0000'),
  scrapQty: nonNegativeDecimalField.default('0.0000'),
  notes: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

const createReworkRequestSchema = z.object({
  operationId: uuidSchema.optional().nullable(),
  reworkQty: positiveDecimalField,
  addedOverheadCost: nonNegativeDecimalField.default('0.0000'),
  reason: z.string().trim().min(3).max(1000),
  expectedVersion: z.number().int().min(1).optional()
});

const recordProductionOutputSchema = z.object({
  outputType: z.enum(MFG_OUTPUT_TYPES).default('FINISHED_GOOD'),
  productId: uuidSchema.optional().nullable(),
  uomId: uuidSchema.optional().nullable(),
  destinationLocationId: uuidSchema.optional().nullable(),
  quantity: positiveDecimalField,
  wastageQty: nonNegativeDecimalField.default('0.0000'),
  effectiveAt: z.string().optional().nullable(),
  postingDate: isoDateSchema.optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  closeOrder: z.boolean().default(false),
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const cancelProductionOrderSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
  returnIssuedMaterials: z.boolean().default(false),
  expectedVersion: z.number().int().min(1).optional()
});

const runMrpSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  planningHorizonDays: z.number().int().min(1).max(365).default(30),
  includeSalesOrders: z.boolean().default(true),
  includeSafetyStock: z.boolean().default(true),
  defaultLeadTimeDays: z.number().int().min(0).max(180).default(7),
  notes: z.string().trim().max(1000).optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const convertMrpSuggestionSchema = z.object({
  destinationLocationId: uuidSchema,
  sourceLocationId: uuidSchema.optional().nullable(),
  preferredSupplierId: uuidSchema.optional().nullable(),
  title: z.string().trim().min(2).max(200).optional(),
  materials: z.array(orderMaterialInputSchema).max(100).optional()
});

module.exports = {
  MFG_WORK_CENTER_TYPES,
  MFG_WORK_CENTER_STATUSES,
  MFG_ROUTING_STATUSES,
  MFG_ORDER_PRIORITIES,
  MFG_ORDER_STATUSES,
  MFG_OUTPUT_TYPES,
  MFG_MRP_SUGGESTION_TYPES,
  MFG_MRP_SUGGESTION_STATUSES,
  upsertMfgControlSettingsSchema,
  createWorkCenterSchema,
  routingOperationInputSchema,
  createRoutingSchema,
  orderMaterialInputSchema,
  createProductionOrderSchema,
  decideProductionOrderSchema,
  substituteMaterialLineSchema,
  issueMaterialsSchema,
  completeOrderOperationSchema,
  createReworkRequestSchema,
  recordProductionOutputSchema,
  cancelProductionOrderSchema,
  runMrpSchema,
  convertMrpSuggestionSchema
};
