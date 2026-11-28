import { z } from 'zod';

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
