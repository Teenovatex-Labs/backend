import { Router, type NextFunction, type Response } from 'express';
import { audit } from '../lib/audit.js';
import { getPartnerImpact, getPartnerShowcase, getPartnerShowcaseProject } from '../controllers/partner.js';
import { requireAuth, requirePermission, type AuthRequest } from '../middleware/auth.js';

const router = Router();

const auditPartnerView =
  (endpoint: string) =>
  async (req: AuthRequest, _res: Response, next: NextFunction): Promise<void> => {
    await audit(req.userId ?? null, 'partner.view', { type: 'endpoint', id: endpoint });
    next();
  };

router.get('/impact', requireAuth, auditPartnerView('/partner/impact'), requirePermission('partner.read'), getPartnerImpact);
router.get('/showcase', requireAuth, auditPartnerView('/partner/showcase'), requirePermission('partner.read'), getPartnerShowcase);
router.get('/showcase/:slug', requireAuth, auditPartnerView('/partner/showcase/:slug'), requirePermission('partner.read'), getPartnerShowcaseProject);

export default router;
