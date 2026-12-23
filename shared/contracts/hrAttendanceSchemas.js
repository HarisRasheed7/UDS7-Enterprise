'use strict';

const { z } = require('zod');

const HR_SHIFT_STATUSES = Object.freeze(['ACTIVE', 'INACTIVE', 'ARCHIVED']);
const HR_HOLIDAY_TYPES = Object.freeze(['PUBLIC', 'COMPANY', 'OPTIONAL']);
const HR_ATTENDANCE_STATUSES = Object.freeze([
  'PRESENT',
  'LATE',
  'HALF_DAY',
  'ABSENT',
  'ON_LEAVE',
  'HOLIDAY',
  'OFF_DAY'
]);
const HR_ATTENDANCE_SOURCE_TYPES = Object.freeze(['MANUAL', 'IMPORT', 'CLOCK', 'CORRECTION']);
const HR_ATTENDANCE_RECORD_STATUSES = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'REJECTED',
  'LOCKED'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const timeHmSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/);
const isoDateTimeSchema = z.string().datetime({ offset: true });

const createShiftSchema = z.object({
  shiftCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  timezone: z.string().trim().min(2).max(64).default('Asia/Karachi'),
  startTime: timeHmSchema,
  endTime: timeHmSchema,
  isOvernight: z.boolean().default(false),
  breakMinutes: z.number().int().min(0).max(360).default(60),
  graceLateMinutes: z.number().int().min(0).max(180).default(15),
  roundingIntervalMinutes: z
    .number()
    .int()
    .refine((v) => [1, 5, 10, 15, 30].includes(v), 'Rounding interval must be 1, 5, 10, 15, or 30.')
    .default(15),
  overtimeThresholdMinutes: z.number().int().min(60).max(1440).default(480),
  status: z.enum(HR_SHIFT_STATUSES).default('ACTIVE')
});

const createShiftScheduleSchema = z
  .object({
    employeeId: uuidSchema,
    shiftId: uuidSchema,
    branchId: uuidSchema.optional().nullable(),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.optional().nullable(),
    workDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([1, 2, 3, 4, 5]),
    isActive: z.boolean().default(true)
  })
  .refine(
    (d) => !d.effectiveTo || d.effectiveTo >= d.effectiveFrom,
    'effectiveTo must be on or after effectiveFrom.'
  );

const createHolidaySchema = z.object({
  branchId: uuidSchema.optional().nullable(),
  holidayDate: isoDateSchema,
  name: z.string().trim().min(2).max(160),
  holidayType: z.enum(HR_HOLIDAY_TYPES).default('PUBLIC'),
  isPaid: z.boolean().default(true)
});

const attendanceCaptureItemSchema = z.object({
  employeeId: uuidSchema,
  shiftId: uuidSchema.optional().nullable(),
  attendanceDate: isoDateSchema,
  checkInAt: isoDateTimeSchema.optional().nullable(),
  checkOutAt: isoDateTimeSchema.optional().nullable(),
  attendanceStatus: z.enum(HR_ATTENDANCE_STATUSES).optional(),
  sourceType: z.enum(HR_ATTENDANCE_SOURCE_TYPES).default('MANUAL'),
  deviceReference: z.string().trim().max(120).optional().nullable(),
  externalEventId: z.string().trim().max(120).optional().nullable(),
  correctionReason: z.string().trim().max(1000).optional().nullable(),
  submitForApproval: z.boolean().default(true)
});

const importAttendanceBatchSchema = z.object({
  records: z.array(attendanceCaptureItemSchema).min(1).max(200),
  idempotencyKey: z.string().trim().min(4).max(128).optional().nullable()
});

const correctAttendanceSchema = z.object({
  shiftId: uuidSchema.optional().nullable(),
  checkInAt: isoDateTimeSchema.optional().nullable(),
  checkOutAt: isoDateTimeSchema.optional().nullable(),
  attendanceStatus: z.enum(HR_ATTENDANCE_STATUSES).optional(),
  correctionReason: z.string().trim().min(3).max(1000),
  expectedVersion: z.number().int().min(1).optional()
});

const decideAttendanceSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(500).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

const createPayrollTimesheetSnapshotSchema = z
  .object({
    periodStart: isoDateSchema,
    periodEnd: isoDateSchema,
    notes: z.string().trim().max(1000).optional().nullable()
  })
  .refine((d) => d.periodEnd >= d.periodStart, 'periodEnd must be on or after periodStart.');

module.exports = {
  HR_SHIFT_STATUSES,
  HR_HOLIDAY_TYPES,
  HR_ATTENDANCE_STATUSES,
  HR_ATTENDANCE_SOURCE_TYPES,
  HR_ATTENDANCE_RECORD_STATUSES,
  createShiftSchema,
  createShiftScheduleSchema,
  createHolidaySchema,
  attendanceCaptureItemSchema,
  importAttendanceBatchSchema,
  correctAttendanceSchema,
  decideAttendanceSchema,
  createPayrollTimesheetSnapshotSchema
};
