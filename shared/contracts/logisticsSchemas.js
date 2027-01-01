'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const LOG_CARRIER_TYPES = Object.freeze([
  'INTERNAL_FLEET',
  'COURIER',
  'FREIGHT',
  'THIRD_PARTY_API'
]);
const LOG_SHIPMENT_STATUSES = Object.freeze([
  'DRAFT',
  'PICKING',
  'PACKED',
  'DISPATCHED',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'FAILED_DELIVERY',
  'RETURN_REQUESTED',
  'CANCELLED'
]);
const LOG_CARRIER_SYNC_STATUSES = Object.freeze([
  'NOT_REQUIRED',
  'PENDING',
  'SYNCED',
  'FAILED',
  'RETRYING'
]);
const LOG_POD_OUTCOMES = Object.freeze([
  'DELIVERED_FULL',
  'DELIVERED_PARTIAL',
  'REFUSED',
  'UNDELIVERABLE'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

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
  const str = String(val).trim();
  if (!/^\d+(?:\.\d{1,4})?$/.test(str)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return Number(str).toFixed(4);
});

const createCarrierSchema = z.object({
  carrierCode: z.string().trim().min(2).max(64),
  carrierName: z.string().trim().min(2).max(160),
  carrierType: z.enum(LOG_CARRIER_TYPES).optional().default('COURIER'),
  integrationConnectorKey: z.string().trim().max(120).optional().nullable(),
  trackingUrlTemplate: z.string().trim().max(255).optional().nullable(),
  defaultChargePkr: nonNegativeDecimalField.optional().default('0.0000'),
  serviceLevels: z.array(z.string().trim().min(1).max(32)).max(16).optional(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createRouteSchema = z.object({
  routeCode: z.string().trim().min(2).max(64),
  routeName: z.string().trim().min(2).max(160),
  originLocationId: uuidSchema,
  destinationZone: z.string().trim().min(2).max(120),
  distanceKm: nonNegativeDecimalField.optional().default('0.0000'),
  estimatedTransitHours: z.number().int().min(1).max(720).optional().default(24),
  baseRatePkr: nonNegativeDecimalField.optional().default('0.0000'),
  notes: z.string().trim().max(2000).optional().nullable()
});

const shipmentLineInputSchema = z.object({
  salesOrderLineId: uuidSchema.optional().nullable(),
  productId: uuidSchema,
  uomId: uuidSchema,
  plannedQty: positiveDecimalField,
  batchNumber: z.string().trim().max(100).optional().nullable(),
  packageLabel: z.string().trim().max(80).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable()
});

const createShipmentSchema = z.object({
  companyId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  salesOrderId: uuidSchema.optional().nullable(),
  customerId: uuidSchema.optional().nullable(),
  carrierId: uuidSchema.optional().nullable(),
  routeId: uuidSchema.optional().nullable(),
  originLocationId: uuidSchema,
  warehouseId: uuidSchema.optional().nullable(),
  serviceLevel: z.string().trim().min(1).max(32).optional().default('STANDARD'),
  shippingChargePkr: nonNegativeDecimalField.optional(),
  scheduledDispatchDate: isoDateSchema,
  estimatedDeliveryDate: isoDateSchema.optional().nullable(),
  destinationAddress: z.string().trim().max(1000).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  lines: z.array(shipmentLineInputSchema).min(1).max(200)
});

const pickPackLineSchema = z.object({
  lineId: uuidSchema,
  pickedQty: nonNegativeDecimalField.optional(),
  packedQty: nonNegativeDecimalField.optional(),
  packageLabel: z.string().trim().max(80).optional().nullable()
});

const pickPackShipmentSchema = z.object({
  stage: z.enum(['PICKING', 'PACKED']),
  lines: z.array(pickPackLineSchema).min(1).max(200),
  notes: z.string().trim().max(2000).optional().nullable()
});

const dispatchShipmentSchema = z.object({
  carrierId: uuidSchema.optional().nullable(),
  trackingNumber: z.string().trim().min(2).max(120).optional(),
  simulateCarrierFailure: z.boolean().optional().default(false),
  notes: z.string().trim().max(2000).optional().nullable()
});

const carrierRetrySchema = z.object({
  trackingNumber: z.string().trim().min(2).max(120).optional(),
  simulateCarrierFailure: z.boolean().optional().default(false),
  notes: z.string().trim().max(1000).optional().nullable()
});

const addTrackingEventSchema = z.object({
  eventStatus: z.enum(['DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'FAILED_DELIVERY']),
  locationLabel: z.string().trim().max(160).optional().nullable(),
  carrierEventCode: z.string().trim().max(64).optional().nullable(),
  eventNote: z.string().trim().min(2).max(1000)
});

const recordPodSchema = z.object({
  deliveryOutcome: z.enum(LOG_POD_OUTCOMES),
  recipientName: z.string().trim().max(160).optional().nullable(),
  recipientContact: z.string().trim().max(80).optional().nullable(),
  signatureRef: z.string().trim().max(160).optional().nullable(),
  photoRef: z.string().trim().max(255).optional().nullable(),
  failureReason: z.string().trim().max(2000).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const handoffReturnSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
  returnToStock: z.boolean().optional().default(true)
});

const cancelShipmentSchema = z.object({
  reason: z.string().trim().min(3).max(1000)
});

module.exports = {
  LOG_CARRIER_TYPES,
  LOG_SHIPMENT_STATUSES,
  LOG_CARRIER_SYNC_STATUSES,
  LOG_POD_OUTCOMES,
  createCarrierSchema,
  createRouteSchema,
  createShipmentSchema,
  pickPackShipmentSchema,
  dispatchShipmentSchema,
  carrierRetrySchema,
  addTrackingEventSchema,
  recordPodSchema,
  handoffReturnSchema,
  cancelShipmentSchema
};
