import { z } from 'zod';

export const createAccessInviteSchema = z.object({
  email: z.string().trim().email().transform((email) => email.toLowerCase()),
  role: z.enum(['tutor', 'partner']),
});
