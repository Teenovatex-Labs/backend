import { Router } from 'express';
import { createPartnerInquiry, listPartnerInquiries, updatePartnerInquiry } from '../controllers/partnerInquiries.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/auth.js';
import { writeLimiter } from '../middleware/rateLimiter.js';
import { validate } from '../middleware/validate.js';
import { createPartnerInquirySchema, updatePartnerInquirySchema } from '../schemas/partner.js';

const router = Router();

router.post(
  '/partner/inquiries',
  requireAuth,
  writeLimiter,
  requirePermission('partner.read'),
  requireRole('partner'),
  validate(createPartnerInquirySchema),
  createPartnerInquiry
);
router.get('/admin/partner-inquiries', requireAuth, requirePermission('access.manage'), listPartnerInquiries);
router.patch(
  '/admin/partner-inquiries/:id',
  requireAuth,
  requirePermission('access.manage'),
  validate(updatePartnerInquirySchema),
  updatePartnerInquiry
);

export default router;
