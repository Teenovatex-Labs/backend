import { z } from 'zod';

const httpsUrlSchema = z.string().url().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}, 'URLs must use HTTPS');

const resourceSchema = z.object({
  label: z.string().trim().min(1).max(120),
  url: httpsUrlSchema,
});

const assignmentFields = {
  title: z.string().trim().min(3).max(120),
  instructions: z.string().trim().min(3).max(5000),
  due_at: z.string().datetime({ offset: true }).nullable().optional(),
  max_points: z.number().int().min(1).max(100000),
  status: z.enum(['draft', 'published', 'closed']).optional(),
  resources: z.array(resourceSchema).max(10).optional(),
};

export const createAssignmentSchema = z.object(assignmentFields);
export const updateAssignmentSchema = z
  .object(assignmentFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');

const submissionFields = {
  text: z.string().trim().min(1).max(10000).optional(),
  link: httpsUrlSchema.optional(),
};

export const submissionSchema = z
  .object(submissionFields)
  .refine((value) => value.text !== undefined || value.link !== undefined, 'Text or link is required');

export const gradeSchema = z.object({
  points: z.number().int().min(0).max(100000),
  feedback: z.string().trim().min(1).max(5000),
});
