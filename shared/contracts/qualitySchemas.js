'use strict';

const { z } = require('zod');
const { parseDecimalString, parsePositiveDecimalString } = require('./inventorySchemas');

const QM_INSPECTION_STAGES = Object.freeze(['INCOMING', 'IN_PROCESS', 'FINAL', 'RETURN_REVIEW']);
const QM_SAMPLING_TYPES = Object.freeze(['FIXED_QTY', 'PERCENTAGE', 'FULL_100']);
const QM_PLAN_STATUSES = Object.freeze(['DRAFT', 'ACTIVE', 'ARCHIVED']);
const QM_CHECK_TYPES = Object.freeze(['NUMERIC_RANGE', 'BOOLEAN_PASS_FAIL', 'VISUAL_GRADE']);
const QM_SOURCE_TYPES = Object.freeze([
  'PURCHASE_RECEIPT',
  'PRODUCTION_ORDER',
  'INVENTORY_LOT',
  'SALES_RETURN',
  'MANUAL'
]);
const QM_INSPECTION_STATUSES = Object.freeze([
  'DRAFT',
  'IN_PROGRESS',
  'PENDING_APPROVAL',
  'PASSED',
  'FAILED',
  'CONDITIONALLY_APPROVED',
  'CANCELLED'
]);
const QM_DISPOSITIONS = Object.freeze([
  'PENDING',
  'ACCEPT',
  'REJECT',
  'QUARANTINE',
  'REWORK',
  'SCRAP'
]);
const QM_HOLD_TYPES = Object.freeze(['QUALITY_HOLD', 'QUARANTINE', 'REWORK_HOLD', 'SCRAP_HOLD']);
const QM_HOLD_STATUSES = Object.freeze(['ACTIVE', 'RELEASED', 'OVERRIDDEN', 'SCRAPPED']);
const QM_DEFECT_CATEGORIES = Object.freeze([
  'DIMENSIONAL',
  'VISUAL',
  'FUNCTIONAL',
  'PACKAGING',
  'CONTAMINATION',
  'DOCUMENTATION',
  'OTHER'
]);
const QM_SEVERITIES = Object.freeze(['MINOR', 'MAJOR', 'CRITICAL']);
const QM_NCR_STATUSES = Object.freeze([
  'OPEN',
  'UNDER_INVESTIGATION',
  'CAPA_REQUIRED',
  'CLOSED',
  'CANCELLED'
]);
const QM_CAPA_TYPES = Object.freeze(['CORRECTIVE', 'PREVENTIVE']);
const QM_CAPA_STATUSES = Object.freeze(['OPEN', 'IN_PROGRESS', 'VERIFIED', 'CLOSED', 'CANCELLED']);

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

const nonNegativeDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseDecimalString(val, { min: 0, maxScale: 4 });
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const nullableDecimalField = z
  .union([z.string(), z.number()])
  .transform((val, ctx) => {
    const num = Number(val);
    if (!Number.isFinite(num)) {
      ctx.addIssue({ code: 'custom', message: 'Value must be a finite number.' });
      return z.NEVER;
    }
    return num.toFixed(4);
  })
  .optional()
  .nullable();

const checkpointInputSchema = z.object({
  lineNo: z.number().int().min(1).optional(),
  checkpointCode: z.string().trim().min(1).max(64),
  checkpointName: z.string().trim().min(1).max(160),
  checkType: z.enum(QM_CHECK_TYPES),
  uomId: uuidSchema.optional().nullable(),
  targetValue: nullableDecimalField,
  minValue: nullableDecimalField,
  maxValue: nullableDecimalField,
  expectedBoolean: z.boolean().optional().nullable(),
  acceptableGrades: z.array(z.string().trim().min(1).max(32)).max(16).optional(),
  isCritical: z.boolean().optional().default(false),
  instructions: z.string().trim().max(2000).optional().nullable()
});

const createInspectionPlanSchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  planCode: z.string().trim().min(2).max(64).optional(),
  planName: z.string().trim().min(2).max(160),
  inspectionStage: z.enum(QM_INSPECTION_STAGES),
  productId: uuidSchema.optional().nullable(),
  productCategoryId: uuidSchema.optional().nullable(),
  samplingType: z.enum(QM_SAMPLING_TYPES).optional().default('FIXED_QTY'),
  sampleSizeValue: positiveDecimalField.optional().default('1.0000'),
  aqlPercent: nonNegativeDecimalField.optional().default('0.0000'),
  autoHoldOnFail: z.boolean().optional().default(true),
  status: z.enum(QM_PLAN_STATUSES).optional().default('ACTIVE'),
  notes: z.string().trim().max(2000).optional().nullable(),
  checkpoints: z.array(checkpointInputSchema).min(1).max(100)
});

const updateInspectionPlanSchema = z.object({
  planName: z.string().trim().min(2).max(160).optional(),
  inspectionStage: z.enum(QM_INSPECTION_STAGES).optional(),
  productId: uuidSchema.optional().nullable(),
  productCategoryId: uuidSchema.optional().nullable(),
  samplingType: z.enum(QM_SAMPLING_TYPES).optional(),
  sampleSizeValue: positiveDecimalField.optional(),
  aqlPercent: nonNegativeDecimalField.optional(),
  autoHoldOnFail: z.boolean().optional(),
  status: z.enum(QM_PLAN_STATUSES).optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
  checkpoints: z.array(checkpointInputSchema).min(1).max(100).optional()
});

const createInspectionSchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  planId: uuidSchema.optional().nullable(),
  inspectionStage: z.enum(QM_INSPECTION_STAGES),
  sourceType: z.enum(QM_SOURCE_TYPES),
  sourceReference: z.string().trim().max(120).optional().nullable(),
  sourceId: uuidSchema.optional().nullable(),
  productId: uuidSchema,
  uomId: uuidSchema,
  locationId: uuidSchema,
  warehouseId: uuidSchema.optional().nullable(),
  lotId: uuidSchema.optional().nullable(),
  batchNumber: z.string().trim().max(120).optional().nullable(),
  inspectedQty: positiveDecimalField,
  sampleQty: positiveDecimalField.optional(),
  inspectorNotes: z.string().trim().max(2000).optional().nullable()
});

const inspectionMeasurementLineSchema = z.object({
  checkpointId: uuidSchema.optional().nullable(),
  lineNo: z.number().int().min(1).optional(),
  checkpointCode: z.string().trim().min(1).max(64).optional(),
  checkpointName: z.string().trim().min(1).max(160).optional(),
  checkType: z.enum(QM_CHECK_TYPES).optional(),
  isCritical: z.boolean().optional(),
  measuredValue: nullableDecimalField,
  measuredBoolean: z.boolean().optional().nullable(),
  measuredGrade: z.string().trim().max(32).optional().nullable(),
  sampleUnitNo: z.number().int().min(1).optional().default(1),
  defectCount: z.number().int().min(0).optional().default(0),
  defectCode: z.string().trim().max(48).optional().nullable(),
  evaluationNote: z.string().trim().max(1000).optional().nullable()
});

const recordInspectionResultsSchema = z.object({
  passedQty: nonNegativeDecimalField.optional(),
  failedQty: nonNegativeDecimalField.optional(),
  inspectorNotes: z.string().trim().max(2000).optional().nullable(),
  submitForApproval: z.boolean().optional().default(false),
  results: z.array(inspectionMeasurementLineSchema).min(1).max(200)
});

const approveDispositionSchema = z.object({
  disposition: z.enum(['ACCEPT', 'REJECT', 'QUARANTINE', 'REWORK', 'SCRAP']),
  dispositionNotes: z.string().trim().max(2000).optional().nullable(),
  rejectionReason: z.string().trim().max(1000).optional().nullable(),
  createHoldOnReject: z.boolean().optional().default(true),
  createNcrOnReject: z.boolean().optional().default(false),
  defectCategory: z.enum(QM_DEFECT_CATEGORIES).optional().default('FUNCTIONAL'),
  severity: z.enum(QM_SEVERITIES).optional().default('MAJOR'),
  estimatedCostPkr: nonNegativeDecimalField.optional().default('0.0000')
});

const createQualityHoldSchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  inspectionId: uuidSchema.optional().nullable(),
  productId: uuidSchema,
  locationId: uuidSchema,
  warehouseId: uuidSchema.optional().nullable(),
  lotId: uuidSchema.optional().nullable(),
  batchNumber: z.string().trim().max(120).optional().nullable(),
  heldQty: positiveDecimalField,
  holdType: z.enum(QM_HOLD_TYPES).optional().default('QUALITY_HOLD'),
  reason: z.string().trim().min(3).max(2000)
});

const resolveQualityHoldSchema = z.object({
  action: z.enum(['RELEASE', 'OVERRIDE', 'SCRAP']),
  reason: z.string().trim().min(3).max(2000)
});

const createNcrSchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  inspectionId: uuidSchema.optional().nullable(),
  holdId: uuidSchema.optional().nullable(),
  productId: uuidSchema,
  locationId: uuidSchema.optional().nullable(),
  lotId: uuidSchema.optional().nullable(),
  batchNumber: z.string().trim().max(120).optional().nullable(),
  defectCategory: z.enum(QM_DEFECT_CATEGORIES).optional().default('FUNCTIONAL'),
  severity: z.enum(QM_SEVERITIES).optional().default('MAJOR'),
  affectedQty: positiveDecimalField,
  estimatedCostPkr: nonNegativeDecimalField.optional().default('0.0000'),
  currencyCode: currencyCodeSchema.optional().default('PKR'),
  problemStatement: z.string().trim().min(3).max(4000),
  containmentAction: z.string().trim().max(2000).optional().nullable(),
  requiresCapa: z.boolean().optional().default(true)
});

const updateNcrSchema = z.object({
  status: z.enum(QM_NCR_STATUSES).optional(),
  defectCategory: z.enum(QM_DEFECT_CATEGORIES).optional(),
  severity: z.enum(QM_SEVERITIES).optional(),
  rootCause: z.string().trim().max(4000).optional().nullable(),
  containmentAction: z.string().trim().max(2000).optional().nullable(),
  estimatedCostPkr: nonNegativeDecimalField.optional(),
  requiresCapa: z.boolean().optional()
});

const createCapaSchema = z.object({
  actionType: z.enum(QM_CAPA_TYPES).optional().default('CORRECTIVE'),
  title: z.string().trim().min(3).max(180),
  actionPlan: z.string().trim().min(3).max(4000),
  ownerUserId: uuidSchema.optional().nullable(),
  dueDate: isoDateSchema,
  effectivenessCriteria: z.string().trim().max(2000).optional().nullable()
});

const updateCapaSchema = z.object({
  status: z.enum(QM_CAPA_STATUSES),
  verificationNotes: z.string().trim().max(2000).optional().nullable()
});

module.exports = {
  QM_INSPECTION_STAGES,
  QM_SAMPLING_TYPES,
  QM_PLAN_STATUSES,
  QM_CHECK_TYPES,
  QM_SOURCE_TYPES,
  QM_INSPECTION_STATUSES,
  QM_DISPOSITIONS,
  QM_HOLD_TYPES,
  QM_HOLD_STATUSES,
  QM_DEFECT_CATEGORIES,
  QM_SEVERITIES,
  QM_NCR_STATUSES,
  QM_CAPA_TYPES,
  QM_CAPA_STATUSES,
  createInspectionPlanSchema,
  updateInspectionPlanSchema,
  createInspectionSchema,
  recordInspectionResultsSchema,
  approveDispositionSchema,
  createQualityHoldSchema,
  resolveQualityHoldSchema,
  createNcrSchema,
  updateNcrSchema,
  createCapaSchema,
  updateCapaSchema
};
