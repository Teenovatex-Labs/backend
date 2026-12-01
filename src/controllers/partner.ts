import type { Response } from 'express';
import { getPartnerMetrics } from '../lib/partnerMetrics.js';
import type { AuthRequest } from '../middleware/auth.js';
import { partnerImpactResponseSchema } from '../schemas/partner.js';

export const getPartnerImpact = async (req: AuthRequest, res: Response): Promise<void> => {
  const impact = partnerImpactResponseSchema.parse(await getPartnerMetrics());
  res.json(impact);
};
