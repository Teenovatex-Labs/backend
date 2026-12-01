import { Router, type NextFunction, type Response } from 'express';
import { audit } from '../lib/audit.js';
import { getPartnerImpact } from '../controllers/partner.js';
import { requireAuth, requirePermission, type AuthRequest } from '../middleware/auth.js';

const router = Router();

const auditImpactView = async (req: AuthRequest, _res: Response, next: NextFunction): Promise<void> => {
  await audit(req.userId ?? null, 'partner.view', { type: 'endpoint', id: '/partner/impact' });
  next();
};

router.get('/impact', requireAuth, auditImpactView, requirePermission('partner.read'), getPartnerImpact);

export default router;
