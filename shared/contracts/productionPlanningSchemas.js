'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const PP_DEMAND_SOURCES = Object.freeze(['MANUAL_FORECAST', 'SALES_ORDER', 'SAFETY_STOCK']);
const PP_DEMAND_STATUSES = Object.freeze(['DRAFT', 'ACTIVE', 'CONSUMED', 'CANCELLED']);
const PP_PRIORITIES = Object.freeze(['LOW', 'NORMAL', 'HIGH', 'URGENT']);
const PP_SCHEDULING_MODES = Object.freeze(['FINITE_CAPACITY', 'INFINITE_CAPACITY']);
const PP_SCHEDULE_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'PARTIALLY_RELEASED',
  'RELEASED',
  'SUPERSEDED'
]);
const PP_PLANNED_ORDER_STATUSES = Object.freeze([
  'PLANNED',
  'RESCHEDULED',
  'RELEASED',
  'CANCELLED'
]);
const PP_EXCEPTION_TYPES = Object.freeze([
  'BOTTLENECK_OVERLOAD',
  'MATERIAL_SHORTAGE',
  'PAST_DUE_DEMAND',
  'CAPACITY_UNAVAILABLE'
]);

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

const upsertCapacityCalendarSchema = z
  .object({
    workCenterId: uuidSchema,
    calendarDate: isoDateSchema.optional().nullable(),
    dayOfWeek: z.number().int().min(0).max(6).optional().nullable(),
    shiftHours: z.number().min(0).max(24).default(8),
    efficiencyPct: z.number().positive().max(200).default(100),
    maintenanceDowntimeMinutes: z.number().int().min(0).max(1440).default(0),
    isWorkingDay: z.boolean().default(true),
    notes: z.string().trim().max(500).optional().nullable()
  })
  .refine((d) => Boolean(d.calendarDate) || (d.dayOfWeek !== undefined && d.dayOfWeek !== null), {
    message: 'Either calendarDate or dayOfWeek must be provided.'
  });

const createDemandPlanSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  demandSource: z.enum(PP_DEMAND_SOURCES).default('MANUAL_FORECAST'),
  productId: uuidSchema,
  uomId: uuidSchema.optional().nullable(),
  locationId: uuidSchema,
  routingId: uuidSchema.optional().nullable(),
  bomRevisionId: uuidSchema.optional().nullable(),
  requiredQty: positiveDecimalField,
  requiredDate: isoDateSchema,
  priority: z.enum(PP_PRIORITIES).default('NORMAL'),
  currencyCode: currencyCodeSchema.default('PKR'),
  notes: z.string().trim().max(1000).optional().nullable()
});

const createProductionScheduleSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  name: z.string().trim().min(2).max(160),
  horizonStart: isoDateSchema,
  horizonEnd: isoDateSchema,
  schedulingMode: z.enum(PP_SCHEDULING_MODES).default('FINITE_CAPACITY'),
  includeSalesOrders: z.boolean().default(true),
  includeCommittedMoLoad: z.boolean().default(true),
  currencyCode: currencyCodeSchema.default('PKR'),
  demandPlanIds: z.array(uuidSchema).max(200).optional(),
  submitImmediately: z.boolean().default(false),
  notes: z.string().trim().max(1000).optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const decideProductionScheduleSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'SUPERSEDE']),
  reason: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const reschedulePlannedOrderSchema = z.object({
  scheduledStartDate: isoDateSchema,
  scheduledEndDate: isoDateSchema.optional(),
  priority: z.enum(PP_PRIORITIES).optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

const releasePlannedOrderSchema = z.object({
  destinationLocationId: uuidSchema.optional().nullable(),
  submitImmediately: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

module.exports = {
  PP_DEMAND_SOURCES,
  PP_DEMAND_STATUSES,
  PP_PRIORITIES,
  PP_SCHEDULING_MODES,
  PP_SCHEDULE_STATUSES,
  PP_PLANNED_ORDER_STATUSES,
  PP_EXCEPTION_TYPES,
  upsertCapacityCalendarSchema,
  createDemandPlanSchema,
  createProductionScheduleSchema,
  decideProductionScheduleSchema,
  reschedulePlannedOrderSchema,
  releasePlannedOrderSchema
};
