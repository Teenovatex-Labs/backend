import { z } from 'zod';

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date as YYYY-MM-DD')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, 'Enter a real calendar date');

const httpsUrl = z
  .string()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Meeting URLs must use HTTPS');

const classFields = {
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(4000),
  level: z.string().trim().max(50).nullable().optional(),
  capacity: z.number().int().positive().optional(),
  status: z.enum(['draft', 'open', 'closed']).optional(),
  starts_on: dateOnly.nullable().optional(),
  ends_on: dateOnly.nullable().optional(),
};

const validateClassDates = (value: { starts_on?: string | null; ends_on?: string | null }, ctx: z.RefinementCtx) => {
  if (value.starts_on && value.ends_on && value.ends_on < value.starts_on) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ends_on'], message: 'The end date must not be before the start date' });
  }
};

export const createClassSchema = z.object(classFields).superRefine(validateClassDates);
export const updateClassSchema = z
  .object(classFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required')
  .superRefine(validateClassDates);

const sessionFields = {
  starts_at: z.string().datetime({ offset: true }),
  ends_at: z.string().datetime({ offset: true }),
  meeting_url: httpsUrl.nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  second_person_id: z.string().uuid().nullable().optional(),
};

const validateSessionDates = (value: { starts_at?: string; ends_at?: string }, ctx: z.RefinementCtx) => {
  if (value.starts_at && value.ends_at && new Date(value.ends_at) <= new Date(value.starts_at)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ends_at'], message: 'The session must end after it starts' });
  }
};

export const createSessionSchema = z.object(sessionFields).superRefine(validateSessionDates);
export const updateSessionSchema = z
  .object(sessionFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required')
  .superRefine(validateSessionDates);
