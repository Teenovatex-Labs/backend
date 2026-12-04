import { z } from 'zod';

export const updatePartnerProfileSchema = z
  .object({
    organization: z.string().trim().min(1).max(160).optional(),
    kind: z.enum(['investor', 'grant_maker', 'sponsor', 'other']).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one profile field must be provided');

export const partnerViewsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().uuid().optional(),
  })
  .strict();

const metricsSchema = z
  .object({
    members_joined: z.number().int().nonnegative(),
    labs_created: z.number().int().nonnegative(),
    lessons_completed: z.number().int().nonnegative(),
    events_held: z.number().int().nonnegative(),
    classes_run: z.number().int().nonnegative(),
  })
  .strict();

export const partnerImpactResponseSchema = z
  .object({
    period: z
      .object({
        from_month: z.string().regex(/^\d{4}-\d{2}$/),
        to_month: z.string().regex(/^\d{4}-\d{2}$/),
      })
      .strict(),
    suppression_threshold: z.number().int().min(10).max(1000),
    totals: metricsSchema,
    monthly: z.array(
      z
        .object({
          month: z.string().regex(/^\d{4}-\d{2}$/),
          ...metricsSchema.shape,
        })
        .strict()
    ),
    countries: z.array(
      z
        .object({
          country: z.string().min(1).max(80),
          member_count: z.number().int().nonnegative().nullable(),
          suppressed: z.boolean(),
        })
        .strict()
        .refine((value) => value.suppressed === (value.member_count === null))
    ),
  })
  .strict();
