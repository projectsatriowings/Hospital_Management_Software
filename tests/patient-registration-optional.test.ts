import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  personNameSchema,
  indianMobileSchema,
  optionalEmailSchema,
  isFutureDate,
  sanitizeText,
} from '@enterprise-hms/types';

// Mirrors the core mandatory fields in apps/api/src/routes/patients.ts CreatePatientSchema
const MinimalPatientSchema = z
  .object({
    firstName: personNameSchema('First name'),
    lastName: personNameSchema('Last name'),
    gender: z.string().trim().min(1, 'Gender is required'),
    dateOfBirth: z
      .string()
      .optional()
      .refine((v) => !v || !Number.isNaN(new Date(v).getTime()), { message: 'Enter a valid date of birth' })
      .refine((v) => !v || !isFutureDate(v), { message: 'Date of birth cannot be in the future' }),
    age: z.number().int().min(0).max(120).optional(),
    mobile: indianMobileSchema('Mobile number'),
    email: optionalEmailSchema('Email'),
    address: z.string().optional().nullable().transform((v) => (v ? sanitizeText(v) : '')),
    city: z.string().optional().nullable().transform((v) => (v ? sanitizeText(v) : '')),
    postalCode: z.string().optional().nullable(),
    hasKnownAllergies: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.dateOfBirth && val.age === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dateOfBirth'], message: 'Date of birth (or age) is required' });
    }
  });

describe('Patient Registration — Only Name, Gender, DOB, Mobile Required', () => {
  it('accepts registration with only firstName, lastName, gender, dateOfBirth, and mobile', () => {
    const parsed = MinimalPatientSchema.safeParse({
      firstName: 'Asha',
      lastName: 'Rao',
      gender: 'FEMALE',
      dateOfBirth: '1995-06-15',
      mobile: '9876543210',
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects when name, gender, DOB/age, or mobile is missing', () => {
    expect(
      MinimalPatientSchema.safeParse({
        firstName: '',
        lastName: 'Rao',
        gender: 'FEMALE',
        dateOfBirth: '1995-06-15',
        mobile: '9876543210',
      }).success
    ).toBe(false);

    expect(
      MinimalPatientSchema.safeParse({
        firstName: 'Asha',
        lastName: 'Rao',
        gender: '',
        dateOfBirth: '1995-06-15',
        mobile: '9876543210',
      }).success
    ).toBe(false);

    expect(
      MinimalPatientSchema.safeParse({
        firstName: 'Asha',
        lastName: 'Rao',
        gender: 'FEMALE',
        mobile: '9876543210',
      }).success
    ).toBe(false);

    expect(
      MinimalPatientSchema.safeParse({
        firstName: 'Asha',
        lastName: 'Rao',
        gender: 'FEMALE',
        dateOfBirth: '1995-06-15',
        mobile: '',
      }).success
    ).toBe(false);
  });
});
