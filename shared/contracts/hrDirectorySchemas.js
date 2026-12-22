'use strict';

const { z } = require('zod');

const HR_POSITION_CATEGORIES = Object.freeze([
  'EXECUTIVE',
  'MANAGEMENT',
  'STAFF',
  'TECHNICAL',
  'OPERATIONS',
  'CONTRACTOR'
]);

const HR_POSITION_STATUSES = Object.freeze(['ACTIVE', 'INACTIVE', 'ARCHIVED']);

const HR_EMPLOYMENT_TYPES = Object.freeze([
  'FULL_TIME',
  'PART_TIME',
  'CONTRACT',
  'INTERN',
  'CONSULTANT'
]);

const HR_EMPLOYMENT_STATUSES = Object.freeze([
  'ONBOARDING',
  'PROBATION',
  'ACTIVE',
  'ON_LEAVE',
  'SUSPENDED',
  'TERMINATED',
  'ARCHIVED'
]);

const HR_SKILL_PROFICIENCY_LEVELS = Object.freeze([
  'BEGINNER',
  'INTERMEDIATE',
  'ADVANCED',
  'EXPERT'
]);

const HR_DOCUMENT_CATEGORIES = Object.freeze([
  'CONTRACT',
  'ID_PROOF',
  'TAX_FORM',
  'CERTIFICATION',
  'POLICY_ACK',
  'OTHER'
]);

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const createHrPositionSchema = z.object({
  departmentId: uuidSchema.optional().nullable(),
  positionCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  title: z.string().trim().min(2).max(160),
  jobGrade: z.string().trim().max(48).optional().nullable(),
  employmentCategory: z.enum(HR_POSITION_CATEGORIES).default('STAFF'),
  headcountLimit: z.number().int().min(1).max(10000).optional().nullable(),
  description: z.string().trim().max(2000).optional().nullable(),
  status: z.enum(HR_POSITION_STATUSES).default('ACTIVE')
});

const updateHrPositionSchema = z.object({
  departmentId: uuidSchema.optional().nullable(),
  title: z.string().trim().min(2).max(160).optional(),
  jobGrade: z.string().trim().max(48).optional().nullable(),
  employmentCategory: z.enum(HR_POSITION_CATEGORIES).optional(),
  headcountLimit: z.number().int().min(1).max(10000).optional().nullable(),
  description: z.string().trim().max(2000).optional().nullable(),
  status: z.enum(HR_POSITION_STATUSES).optional(),
  expectedVersion: z.number().int().min(1).optional()
});

const createHrSkillSchema = z.object({
  skillCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(160),
  category: z.string().trim().max(80).optional().nullable(),
  isActive: z.boolean().default(true)
});

const createEmployeeSchema = z.object({
  userId: uuidSchema.optional().nullable(),
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  positionId: uuidSchema.optional().nullable(),
  managerEmployeeId: uuidSchema.optional().nullable(),
  employeeCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .transform((v) => v.toUpperCase())
    .optional(),
  fullName: z.string().trim().min(2).max(200),
  preferredName: z.string().trim().max(120).optional().nullable(),
  workEmail: z.string().trim().email().optional().nullable(),
  workPhone: z.string().trim().max(48).optional().nullable(),
  employmentType: z.enum(HR_EMPLOYMENT_TYPES).default('FULL_TIME'),
  employmentStatus: z.enum(HR_EMPLOYMENT_STATUSES).default('ACTIVE'),
  hireDate: isoDateSchema,
  probationEndDate: isoDateSchema.optional().nullable(),
  // Optional PII fields
  dateOfBirth: isoDateSchema.optional().nullable(),
  nationalIdNumber: z.string().trim().max(64).optional().nullable(),
  gender: z.string().trim().max(32).optional().nullable(),
  maritalStatus: z.string().trim().max(32).optional().nullable(),
  personalEmail: z.string().trim().email().optional().nullable(),
  personalPhone: z.string().trim().max(48).optional().nullable(),
  homeAddress: z.string().trim().max(1000).optional().nullable(),
  // Optional Bank details
  bankName: z.string().trim().max(160).optional().nullable(),
  bankAccountTitle: z.string().trim().max(160).optional().nullable(),
  bankAccountNumber: z.string().trim().max(64).optional().nullable(),
  bankIban: z.string().trim().max(64).optional().nullable()
});

const updateEmployeeSchema = z.object({
  userId: uuidSchema.optional().nullable(),
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  positionId: uuidSchema.optional().nullable(),
  managerEmployeeId: uuidSchema.optional().nullable(),
  fullName: z.string().trim().min(2).max(200).optional(),
  preferredName: z.string().trim().max(120).optional().nullable(),
  workEmail: z.string().trim().email().optional().nullable(),
  workPhone: z.string().trim().max(48).optional().nullable(),
  employmentType: z.enum(HR_EMPLOYMENT_TYPES).optional(),
  probationEndDate: isoDateSchema.optional().nullable(),
  dateOfBirth: isoDateSchema.optional().nullable(),
  nationalIdNumber: z.string().trim().max(64).optional().nullable(),
  gender: z.string().trim().max(32).optional().nullable(),
  maritalStatus: z.string().trim().max(32).optional().nullable(),
  personalEmail: z.string().trim().email().optional().nullable(),
  personalPhone: z.string().trim().max(48).optional().nullable(),
  homeAddress: z.string().trim().max(1000).optional().nullable(),
  bankName: z.string().trim().max(160).optional().nullable(),
  bankAccountTitle: z.string().trim().max(160).optional().nullable(),
  bankAccountNumber: z.string().trim().max(64).optional().nullable(),
  bankIban: z.string().trim().max(64).optional().nullable(),
  expectedVersion: z.number().int().min(1).optional()
});

const archiveRestoreEmployeeSchema = z.object({
  action: z.enum(['ARCHIVE', 'RESTORE']),
  expectedVersion: z.number().int().min(1).optional()
});

const addEmployeeEmergencyContactSchema = z.object({
  contactName: z.string().trim().min(2).max(160),
  relationship: z.string().trim().min(2).max(80),
  phone: z.string().trim().min(3).max(48),
  alternatePhone: z.string().trim().max(48).optional().nullable(),
  isPrimary: z.boolean().default(false)
});

const assignEmployeeSkillSchema = z.object({
  skillId: uuidSchema,
  proficiencyLevel: z.enum(HR_SKILL_PROFICIENCY_LEVELS).default('INTERMEDIATE'),
  certifiedDate: isoDateSchema.optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable()
});

const attachEmployeeDocumentSchema = z.object({
  documentId: uuidSchema,
  documentCategory: z.enum(HR_DOCUMENT_CATEGORIES).default('OTHER'),
  expiryDate: isoDateSchema.optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable()
});

module.exports = {
  HR_POSITION_CATEGORIES,
  HR_POSITION_STATUSES,
  HR_EMPLOYMENT_TYPES,
  HR_EMPLOYMENT_STATUSES,
  HR_SKILL_PROFICIENCY_LEVELS,
  HR_DOCUMENT_CATEGORIES,
  createHrPositionSchema,
  updateHrPositionSchema,
  createHrSkillSchema,
  createEmployeeSchema,
  updateEmployeeSchema,
  archiveRestoreEmployeeSchema,
  addEmployeeEmergencyContactSchema,
  assignEmployeeSkillSchema,
  attachEmployeeDocumentSchema
};
