import { z } from 'zod';

export const joinClassSchema = z.object({
  join_code: z.string().trim().min(20).max(128),
});
