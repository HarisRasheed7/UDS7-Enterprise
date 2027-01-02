'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const FLEET_VEHICLE_TYPES = Object.freeze([
  'VAN',
  'TRUCK',
  'PICKUP',
  'SEDAN',
  'MOTORCYCLE',
  'REEFER'
]);
const FLEET_FUEL_TYPES = Object.freeze(['PETROL', 'DIESEL', 'CNG', 'HYBRID', 'ELECTRIC']);
const FLEET_OWNERSHIP_TYPES = Object.freeze(['OWNED', 'LEASED', 'CONTRACTED']);
const FLEET_VEHICLE_STATUSES = Object.freeze([
  'ACTIVE',
  'IN_MAINTENANCE',
  'OUT_OF_SERVICE',
  'ARCHIVED'
]);
const FLEET_DOC_TYPES = Object.freeze([
  'REGISTRATION',
  'INSURANCE',
  'FITNESS_CERT',
  'ROUTE_PERMIT',
  'EMISSIONS',
  'TAX_TOKEN'
]);
const FLEET_DRIVER_STATUSES = Object.freeze(['ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'ARCHIVED']);
const FLEET_TRIP_STATUSES = Object.freeze(['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
const FLEET_EXPENSE_KINDS = Object.freeze([
  'FUEL',
  'TOLL',
  'PARKING',
  'INSURANCE',
  'REGISTRATION',
  'REPAIR',
  'OTHER'
]);
const FLEET_MAINT_TYPES = Object.freeze(['PREVENTIVE', 'CORRECTIVE', 'STATUTORY']);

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

const nonNegativeDecimalField = (decimals = 4) =>
  z.union([z.string(), z.number()]).transform((val, ctx) => {
    const str = String(val).trim();
    if (!/^\d+(?:\.\d{1,4})?$/.test(str)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Value must be a non-negative decimal with at most 4 decimal places.'
      });
      return z.NEVER;
    }
    return Number(str).toFixed(decimals);
  });

const createFleetComplianceRuleSchema = z.object({
  ruleCode: z.string().trim().min(2).max(64),
  jurisdictionCode: z.string().trim().min(2).max(48),
  jurisdictionName: z.string().trim().min(2).max(160),
  documentType: z.enum(FLEET_DOC_TYPES),
  renewalPeriodMonths: z.number().int().min(1).max(120).optional().default(12),
  warningDaysBeforeExpiry: z.number().int().min(0).max(365).optional().default(30),
  isMandatory: z.boolean().optional().default(true),
  blockDispatchOnExpiry: z.boolean().optional().default(false),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createFleetVehicleSchema = z.object({
  homeLocationId: uuidSchema,
  assetId: uuidSchema.optional().nullable(),
  plateNumber: z.string().trim().min(2).max(48),
  vinOrChassis: z.string().trim().max(80).optional().nullable(),
  make: z.string().trim().min(1).max(80),
  model: z.string().trim().min(1).max(80),
  modelYear: z.number().int().min(1970).max(2100),
  vehicleType: z.enum(FLEET_VEHICLE_TYPES).optional().default('VAN'),
  fuelType: z.enum(FLEET_FUEL_TYPES).optional().default('DIESEL'),
  ownershipType: z.enum(FLEET_OWNERSHIP_TYPES).optional().default('OWNED'),
  jurisdictionCode: z.string().trim().min(2).max(48).optional().default('PK-FED'),
  payloadCapacityKg: nonNegativeDecimalField(2).optional().default('0.00'),
  currentOdometerKm: nonNegativeDecimalField(2).optional().default('0.00'),
  acquisitionCostPkr: nonNegativeDecimalField(4).optional().default('0.0000'),
  notes: z.string().trim().max(2000).optional().nullable()
});

const updateFleetVehicleSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  status: z.enum(FLEET_VEHICLE_STATUSES).optional(),
  homeLocationId: uuidSchema.optional(),
  jurisdictionCode: z.string().trim().min(2).max(48).optional(),
  currentOdometerKm: nonNegativeDecimalField(2).optional(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createFleetVehicleDocSchema = z.object({
  documentType: z.enum(FLEET_DOC_TYPES),
  jurisdictionCode: z.string().trim().min(2).max(48),
  documentNumber: z.string().trim().min(2).max(120),
  issuerName: z.string().trim().max(160).optional().nullable(),
  issueDate: isoDateSchema,
  expiryDate: isoDateSchema,
  renewalCostPkr: nonNegativeDecimalField(4).optional().default('0.0000'),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createFleetDriverSchema = z.object({
  employeeId: uuidSchema.optional().nullable(),
  fullName: z.string().trim().min(2).max(160),
  licenseClass: z.string().trim().min(1).max(32).optional().default('LTV'),
  licenseExpiryDate: isoDateSchema,
  licenseNumber: z.string().trim().min(3).max(80),
  nationalId: z.string().trim().max(64).optional().nullable(),
  personalPhone: z.string().trim().max(48).optional().nullable(),
  homeAddress: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createFleetAssignmentSchema = z.object({
  vehicleId: uuidSchema,
  driverId: uuidSchema,
  startDate: isoDateSchema.optional(),
  startOdometerKm: nonNegativeDecimalField(2).optional(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const completeFleetAssignmentSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  endDate: isoDateSchema.optional(),
  endOdometerKm: nonNegativeDecimalField(2).optional(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createFleetTripSchema = z.object({
  vehicleId: uuidSchema,
  driverId: uuidSchema.optional().nullable(),
  routeId: uuidSchema.optional().nullable(),
  shipmentId: uuidSchema.optional().nullable(),
  tripDate: isoDateSchema.optional(),
  originLabel: z.string().trim().min(2).max(160),
  destinationLabel: z.string().trim().min(2).max(160),
  startGpsCoords: z.string().trim().max(80).optional().nullable(),
  liveLocationNote: z.string().trim().max(500).optional().nullable(),
  startOdometerKm: nonNegativeDecimalField(2).optional(),
  dispatchNow: z.boolean().optional().default(false),
  notes: z.string().trim().max(2000).optional().nullable()
});

const completeFleetTripSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  endOdometerKm: nonNegativeDecimalField(2),
  endGpsCoords: z.string().trim().max(80).optional().nullable(),
  liveLocationNote: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const createFleetInspectionIncidentSchema = z.object({
  recordKind: z.enum(['INSPECTION', 'INCIDENT']),
  vehicleId: uuidSchema,
  driverId: uuidSchema.optional().nullable(),
  tripId: uuidSchema.optional().nullable(),
  categoryOrSeverity: z.string().trim().min(2).max(32),
  occurredOn: isoDateSchema.optional(),
  odometerKm: nonNegativeDecimalField(2).optional(),
  passedFlag: z.boolean().optional().nullable(),
  summary: z.string().trim().min(3).max(2000),
  locationDetail: z.string().trim().max(500).optional().nullable(),
  repairEstimatePkr: nonNegativeDecimalField(4).optional().default('0.0000')
});

const resolveFleetInspectionIncidentSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  status: z.enum(['PASSED', 'ACTION_REQUIRED', 'RESOLVED', 'CLOSED']),
  resolutionNotes: z.string().trim().min(2).max(2000)
});

const createFleetFuelExpenseSchema = z.object({
  entryKind: z.enum(FLEET_EXPENSE_KINDS).optional().default('FUEL'),
  vehicleId: uuidSchema,
  driverId: uuidSchema.optional().nullable(),
  tripId: uuidSchema.optional().nullable(),
  entryDate: isoDateSchema.optional(),
  odometerKm: nonNegativeDecimalField(2).optional(),
  fuelLiters: z
    .union([z.string(), z.number()])
    .transform((val, ctx) => {
      const parsed = parsePositiveDecimalString(val);
      if (parsed === null) {
        ctx.addIssue({
          code: 'custom',
          message: 'fuelLiters must be a positive decimal.'
        });
        return z.NEVER;
      }
      return Number(parsed).toFixed(3);
    })
    .optional()
    .nullable(),
  unitPricePkr: nonNegativeDecimalField(4).optional().nullable(),
  totalAmountPkr: positiveDecimalField,
  vendorName: z.string().trim().max(160).optional().nullable(),
  invoiceRef: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const decideFleetFuelExpenseSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(1000).optional().nullable()
});

const createFleetMaintenanceScheduleSchema = z.object({
  vehicleId: uuidSchema,
  serviceName: z.string().trim().min(2).max(160),
  maintenanceType: z.enum(FLEET_MAINT_TYPES).optional().default('PREVENTIVE'),
  intervalKm: positiveDecimalField.optional().nullable(),
  intervalDays: z.number().int().min(1).max(3650).optional().nullable(),
  lastServiceDate: isoDateSchema.optional().nullable(),
  lastServiceOdometerKm: nonNegativeDecimalField(2).optional().default('0.00'),
  nextDueDate: isoDateSchema.optional().nullable(),
  nextDueOdometerKm: nonNegativeDecimalField(2).optional().nullable(),
  estimatedCostPkr: nonNegativeDecimalField(4).optional().default('0.0000'),
  maintenanceWorkOrderId: uuidSchema.optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const completeFleetMaintenanceSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  completedDate: isoDateSchema.optional(),
  serviceOdometerKm: nonNegativeDecimalField(2).optional(),
  actualCostPkr: nonNegativeDecimalField(4).optional(),
  maintenanceWorkOrderId: uuidSchema.optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable()
});

module.exports = {
  FLEET_VEHICLE_TYPES,
  FLEET_FUEL_TYPES,
  FLEET_OWNERSHIP_TYPES,
  FLEET_VEHICLE_STATUSES,
  FLEET_DOC_TYPES,
  FLEET_DRIVER_STATUSES,
  FLEET_TRIP_STATUSES,
  FLEET_EXPENSE_KINDS,
  FLEET_MAINT_TYPES,
  createFleetComplianceRuleSchema,
  createFleetVehicleSchema,
  updateFleetVehicleSchema,
  createFleetVehicleDocSchema,
  createFleetDriverSchema,
  createFleetAssignmentSchema,
  completeFleetAssignmentSchema,
  createFleetTripSchema,
  completeFleetTripSchema,
  createFleetInspectionIncidentSchema,
  resolveFleetInspectionIncidentSchema,
  createFleetFuelExpenseSchema,
  decideFleetFuelExpenseSchema,
  createFleetMaintenanceScheduleSchema,
  completeFleetMaintenanceSchema
};
