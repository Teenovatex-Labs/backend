import { Router, type NextFunction, type Response } from 'express';
import { approvePartnerProfile, getPartnerMe, listPartnerProfiles, listPartnerViews, updatePartnerProfile } from '../controllers/partnerManagement.js';
import { audit } from '../lib/audit.js';
import { requireAuth, requirePermission, requireRole, type AuthRequest } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { updatePartnerProfileSchema } from '../schemas/partner.js';

const router = Router();

const auditPartnerMeView = async (req: AuthRequest, _res: Response, next: NextFunction): Promise<void> => {
  await audit(req.userId ?? null, 'partner.view', { type: 'endpoint', id: '/partner/me' });
  next();
};

router.get('/partner/me', requireAuth, auditPartnerMeView, requirePermission('partner.read'), requireRole('partner'), getPartnerMe);
router.get('/admin/partners', requireAuth, requirePermission('access.manage'), listPartnerProfiles);
router.patch('/admin/partners/:userId', requireAuth, requirePermission('access.manage'), validate(updatePartnerProfileSchema), updatePartnerProfile);
router.post('/admin/partners/:userId/approve', requireAuth, requirePermission('access.manage'), approvePartnerProfile);
router.get('/admin/partner-views', requireAuth, requirePermission('access.manage'), listPartnerViews);

export default router;
