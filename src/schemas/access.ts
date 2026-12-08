import { z } from 'zod';

const NO_IMAGE_OR_LINK = /(?:^data:|^https?:\/\/|\.(?:png|jpe?g|gif|webp|bmp|tiff|svg|pdf)$)/i;

const pastOrPresentDate = z
  .string()
  .trim()
  .refine((value) => {
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return parsed.toISOString().slice(0, 10) === value && value <= new Date().toISOString().slice(0, 10);
    }
    return parsed.getTime() <= Date.now() + 60_000;
  }, 'Enter a valid past or current date (YYYY-MM-DD or ISO datetime)');

export const createAccessInviteSchema = z.object({
  email: z.string().trim().email().transform((email) => email.toLowerCase()),
  role: z.enum(['tutor', 'partner']),
});

export const createRoleApprovalSchema = z
  .object({
    user_id: z.string().uuid(),
    role: z.enum(['tutor', 'partner']),
  })
  .strict();

const referenceSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    relationship: z.string().trim().min(2).max(120),
    contact: z.string().trim().min(3).max(160),
    is_adult: z.boolean(),
    verified_at: pastOrPresentDate.optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

const photoIdSchema = z
  .object({
    type: z
      .string()
      .trim()
      .min(2)
      .max(80)
      .refine((value) => !NO_IMAGE_OR_LINK.test(value), 'Photo ID type must describe the document type, not an image or URL'),
    checked_at: pastOrPresentDate,
    checked_by: z.string().uuid().optional(),
  })
  .strict();

const codeOfConductSchema = z
  .object({
    accepted: z.literal(true, { errorMap: () => ({ message: 'Code of conduct acceptance is required' }) }),
    accepted_at: pastOrPresentDate.optional(),
  })
  .strict();

const policeClearanceSchema = z
  .object({
    checked: z.literal(true).optional(),
    checked_at: pastOrPresentDate,
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const recordVettingSchema = z
  .object({
    photo_id: photoIdSchema,
    references: z
      .array(referenceSchema)
      .min(2, 'At least two references are required')
      .max(5)
      .refine((refs) => refs.some((ref) => ref.is_adult), 'At least one reference must be from an adult who knows the candidate'),
    code_of_conduct: codeOfConductSchema,
    police_clearance: policeClearanceSchema.nullable().optional(),
  })
  .strict();

export const rejectRoleApprovalSchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
